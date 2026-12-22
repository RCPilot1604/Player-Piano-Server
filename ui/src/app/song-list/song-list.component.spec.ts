import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatDialog } from '@angular/material/dialog';
import { EMPTY, Subject } from 'rxjs';
import { WebsocketService } from '../current-song/websocket.service';
import { PlaybackState } from '../current-song/wsdata';

import { SongListComponent } from './song-list.component';

describe('SongListComponent', () => {
  let component: SongListComponent;
  let fixture: ComponentFixture<SongListComponent>;
  let state: Subject<PlaybackState>;
  let emit: jasmine.Spy;

  beforeEach(async () => {
    state = new Subject<PlaybackState>();
    emit = jasmine.createSpy('emit');
    await TestBed.configureTestingModule({
      imports: [SongListComponent],
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: MatDialog, useValue: {} },
        {
          provide: WebsocketService,
          useValue: { emit, fromEvent: (name: string) => name === 'playbackState' ? state : EMPTY },
        },
      ],
    })
    .compileComponents();

    fixture = TestBed.createComponent(SongListComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne(req => req.url.endsWith('/api/crud')).flush([]);
    TestBed.inject(HttpTestingController).expectOne(req => req.url.endsWith('/api/categories')).flush([]);
    TestBed.inject(HttpTestingController).expectOne(req => req.url.endsWith('/api/playlists')).flush([]);
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('filters the library by title, composer and category', () => {
    const alpha = { id: 1, title: 'Alpha', composer: 'One', category: 'Jazz', midiPath: 'alpha.mid' };
    const beta = { id: 2, title: 'Beta', composer: 'Two', category: 'Classical', midiPath: 'beta.mid' };
    component.songs = [alpha, beta];
    component.search(' alp ', 'title');
    expect(component.visibleSongs).toEqual([alpha]);
    component.search(' TWO ', 'composer');
    expect(component.visibleSongs).toEqual([beta]);
    component.search('', 'category:Jazz');
    expect(component.visibleSongs).toEqual([alpha]);
    component.search('', 'all');
    expect(component.visibleSongs).toEqual([alpha, beta]);
  });

  it('offers the existing edit and delete actions for a MAESTRO song', () => {
    const song = {
      id: 13, title: 'Prelude', composer: 'Bach', category: 'Classical',
      midiPath: 'catalog/maestro-v3.0.0/2018/prelude.midi',
      catalog: {
        dataset: 'MAESTRO v3.0.0', attribution: 'Google LLC and the International Piano-e-Competition',
        url: 'https://magenta.withgoogle.com/datasets/maestro', license: 'CC BY-NC-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/', year: 2018,
      },
    };
    const editSong = spyOn(component, 'openEditSongDialog');
    const deleteSong = spyOn(component, 'deleteSong');
    component.songs = [song];
    component.search('', 'all');
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement;
    element.querySelector<HTMLButtonElement>('button[aria-label="Edit Prelude"]')!.click();
    element.querySelector<HTMLButtonElement>('button[aria-label="Delete Prelude"]')!.click();
    expect(editSong).toHaveBeenCalledOnceWith(song);
    expect(deleteSong).toHaveBeenCalledOnceWith(song);
  });

  it('renders the server selection and sends pause for shared playback', () => {
    const song = { id: 1, title: 'Fixture', composer: 'Test', category: 'Test', midiPath: './assets/midi/fixture.mid' };
    state.next({ song, tracks: [], selectedTracks: [], state: 'playing', volume: 56, position: 12, deviceConnected: true, error: null });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('h2').textContent).toBe('Fixture');
    const pause = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.trim() === 'Pause');
    pause?.click();
    expect(emit).toHaveBeenCalledWith('pause', '');
  });

  it('sends the viewport time when opening a song or playlist and toggles standalone loop', () => {
    const song = { id: 1, title: 'Fixture', composer: 'Test', category: 'Test', midiPath: 'fixture.mid' };
    const element: HTMLElement = fixture.nativeElement;
    const height = element.querySelector<HTMLCanvasElement>('.notes')!.clientHeight;
    const paddingUs = Math.round(height / 0.2 * 1000);
    component.songs = [song];
    component.search('', 'all');
    fixture.detectChanges();
    element.querySelector<HTMLButtonElement>('app-song button')!.click();
    expect(emit).toHaveBeenCalledWith('loadMidi', { midiPath: song.midiPath, paddingUs });
    component.playPlaylist({ id: 5, shuffle: true, loop: false });
    expect(emit).toHaveBeenCalledWith('playPlaylist', { id: 5, shuffle: true, loop: false, paddingUs });

    const playback: PlaybackState = { song, tracks: [], selectedTracks: [], state: 'paused',
      volume: 50, position: 0, deviceConnected: true, error: null };
    state.next(playback);
    fixture.detectChanges();
    const loop = element.querySelector<HTMLButtonElement>('.transport button[aria-pressed]')!;
    expect(loop.getAttribute('aria-pressed')).toBe('false');
    loop.click();
    expect(emit).toHaveBeenCalledWith('setSongLoop', true);
    state.next({ ...playback, songLoop: true });
    fixture.detectChanges();
    expect(loop.getAttribute('aria-pressed')).toBe('true');
    loop.click();
    expect(emit).toHaveBeenCalledWith('setSongLoop', false);
    state.next({ ...playback, playlist: { id: 5, name: 'Set', shuffle: false, loop: true, track: 1, count: 1, loading: false } });
    fixture.detectChanges();
    expect(element.querySelector('.transport button[aria-pressed]')).toBeNull();
  });

  it('sends free play press and cancel with no selected song and disables keys during playback', () => {
    const idle: PlaybackState = {
      song: null, tracks: [], selectedTracks: [], state: 'paused', volume: 37, position: 0, deviceConnected: true,
      freePlayAvailable: true, error: null,
    };
    state.next(idle);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector<HTMLInputElement>('.volume input')?.value).toBe('37');
    const keyboard = element.querySelector<HTMLCanvasElement>('.keyboard')!;
    const bounds = keyboard.getBoundingClientRect();
    spyOn(keyboard, 'setPointerCapture');
    const pointer = { pointerId: 1, clientX: bounds.left + bounds.width / 104, clientY: bounds.bottom - 1 };
    keyboard.dispatchEvent(new PointerEvent('pointerdown', pointer));
    expect(emit).toHaveBeenCalledWith('freePlayKey', { note: 21, pressed: true });
    keyboard.dispatchEvent(new PointerEvent('pointercancel', pointer));
    expect(emit.calls.mostRecent().args).toEqual(['freePlayKey', { note: 21, pressed: false }]);
    state.next({ ...idle, state: 'buffering', freePlayAvailable: false });
    fixture.detectChanges();
    emit.calls.reset();
    keyboard.dispatchEvent(new PointerEvent('pointerdown', pointer));
    expect(emit).not.toHaveBeenCalled();
  });

  it('offers playable MIDI tracks and sends the selected track indexes', () => {
    const song = { id: 1, title: 'Layers', composer: 'Test', category: 'Test', midiPath: 'layers.mid' };
    const tracks = [
      { index: 0, name: 'Tempo', noteCount: 0 },
      { index: 1, name: 'Piano', noteCount: 2 },
      { index: 2, name: 'Strings', noteCount: 3 },
    ];
    state.next({ song, tracks, selectedTracks: [1, 2], state: 'paused', volume: 50,
      position: 0, deviceConnected: true, error: null });
    fixture.detectChanges();
    const options = fixture.nativeElement.querySelectorAll('.track-options input') as NodeListOf<HTMLInputElement>;
    expect(options.length).toBe(2);
    expect(options[0].checked).toBeTrue();
    options[0].click();
    expect(emit).toHaveBeenCalledWith('selectTracks', [2]);
    state.next({ song, tracks, selectedTracks: [2], state: 'paused', volume: 50,
      position: 0, deviceConnected: true, error: null });
    fixture.detectChanges();
    expect(options[1].disabled).toBeTrue();
  });
});
