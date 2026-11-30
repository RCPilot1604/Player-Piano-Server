import { AfterViewInit, Component, DestroyRef, ViewChild, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SongEntry } from '../song-entry';
import { SongComponent } from '../song/song.component';
import { SongsService } from '../songs.service';
import { NgForOf, NgIf } from '@angular/common';
import { AddSongDialogComponent } from '../add-song-dialog/add-song-dialog.component';
import { MatDialog } from '@angular/material/dialog';
import { FormsModule, FormGroup, FormControl, ReactiveFormsModule } from '@angular/forms';
import { CurrentSongComponent } from '../current-song/current-song.component';
import { CategoryService } from '../categories.service';
import { WebsocketService } from '../current-song/websocket.service';
import { PlaybackState } from '../current-song/wsdata';
import { PianoRollComponent } from '../piano-roll/piano-roll.component';
import { serverUrl } from '../server-url';
@Component({
  selector: 'app-song-list',
  imports: [CurrentSongComponent, SongComponent, PianoRollComponent, NgForOf, NgIf, FormsModule, ReactiveFormsModule],
  templateUrl: './song-list.component.html',
  styleUrl: './song-list.component.css'
})
export class SongListComponent implements AfterViewInit {
  @ViewChild(CurrentSongComponent) private currentSong?: CurrentSongComponent;
  @ViewChild(PianoRollComponent) private pianoRoll?: PianoRollComponent;
  readonly httpBase = serverUrl('http');
  songs: SongEntry[] = [];
  visibleSongs: SongEntry[] = [];
  categories: string[] = [];
  songsService: SongsService = inject(SongsService);
  websocket: WebsocketService = inject(WebsocketService);
  playback: PlaybackState | null = null;
  error: string | null = null;
  categoryError: string | null = null;
  private searchQuery = '';
  private searchMode = 'all';
  private destroyRef = inject(DestroyRef);
  dialog: MatDialog = inject(MatDialog);
  
  
  newCategoryForm = new FormGroup(
    {
      category: new FormControl(''),
    }
  );

  constructor(private categoryService: CategoryService,
  ) {
    this.songs = [];
  }
  
  ngOnInit() {
    this.refreshSongs();
    this.refreshCategories();
    this.websocket.fromEvent<PlaybackState>('playbackState')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(state => {
        this.playback = state;
        this.error = state.error;
      });
    this.websocket.fromEvent<string>('playbackError')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(message => this.error = message);
    this.websocket.fromEvent('disconnect')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.playback = null;
        this.error = 'Playback server disconnected.';
      });
    this.websocket.emit('getPlaybackState');
  }

  ngAfterViewInit() {
    this.pianoRoll?.positionFrames.pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(percent => this.currentSong?.showPosition(percent));
  }
  
  refreshSongs() {
    this.songsService.getSong().subscribe(data => {
      this.songs = data;
      this.search(this.searchQuery, this.searchMode);
    });
  }

  refreshCategories() {
    this.categoryService.getCategories().subscribe(data => this.categories = data);
  }

  search(query: string, mode: string) {
    this.searchQuery = query.trim().toLowerCase();
    this.searchMode = mode;
    this.visibleSongs = this.songs.filter(song => {
      if (mode.startsWith('category:') && song.category !== mode.slice('category:'.length)) return false;
      const fields = mode === 'title' ? [song.title] : mode === 'composer' ? [song.composer] :
        [song.title, song.composer, song.category];
      return fields.some(field => field.toLowerCase().includes(this.searchQuery));
    });
  }
  deleteSong(id: number) {
    this.songsService.deleteSong(id).subscribe(() => this.refreshSongs());
  }

  onSongClicked(song: SongEntry) {
    this.websocket.emit('loadMidi', song.midiPath);
  }

  openAddSongDialog(): void {
    const dialogRef = this.dialog.open(AddSongDialogComponent, {
      width: '300px'
    });

    dialogRef.componentInstance.songAdded.subscribe(() => {
      this.refreshSongs();
    });
  }

  addNewCategory(): void {
    const category = this.newCategoryForm.value.category ?? '';
    this.categoryService.addCategory(category).subscribe({
      next: () => {
        this.categoryError = null;
        this.newCategoryForm.reset();
        this.refreshCategories();
      },
      error: response => {
        this.categoryError = response.error?.message ?? 'Unable to add the category.';
      },
    });
  }
}
