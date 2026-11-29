import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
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
        provideHttpClient(),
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
  });

  it('should create', () => {
    expect(component).toBeTruthy();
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
