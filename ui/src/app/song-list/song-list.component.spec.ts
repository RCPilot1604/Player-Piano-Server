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

  it('renders the server selection and sends pause for shared playback', () => {
    const song = { id: 1, title: 'Fixture', composer: 'Test', category: 'Test', midiPath: './assets/midi/fixture.mid' };
    state.next({ song, state: 'playing', volume: 56, position: 12, deviceConnected: true, error: null });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('h2').textContent).toBe('Fixture');
    const pause = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.trim() === 'Pause');
    pause?.click();
    expect(emit).toHaveBeenCalledWith('pause', '');
  });
});
