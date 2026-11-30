import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EMPTY, of } from 'rxjs';
import { MatDialog } from '@angular/material/dialog';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';

import { CategoryService } from '../categories.service';
import { CurrentSongComponent } from '../current-song/current-song.component';
import { WebsocketService } from '../current-song/websocket.service';
import { SongsService } from '../songs.service';
import { SongListComponent } from './song-list.component';

describe('SongListComponent', () => {
  let component: SongListComponent;
  let fixture: ComponentFixture<SongListComponent>;

  beforeEach(async () => {
    const websocket = {
      fromEvent: () => EMPTY,
      emit: () => {},
      disconnect: () => {}
    };

    await TestBed.configureTestingModule({
      imports: [SongListComponent, NoopAnimationsModule],
      providers: [{ provide: MatDialog, useValue: {} }]
    })
    .overrideComponent(SongListComponent, {
      set: {
        providers: [
          { provide: SongsService, useValue: { getSong: () => of([]) } },
          { provide: CategoryService, useValue: { getCategories: () => of([]) } },
          { provide: WebsocketService, useValue: websocket }
        ]
      }
    })
    .overrideComponent(CurrentSongComponent, {
      set: {
        providers: [{ provide: WebsocketService, useValue: websocket }]
      }
    })
    .compileComponents();

    fixture = TestBed.createComponent(SongListComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
