import { AfterViewInit, Component, DestroyRef, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SongEntry } from '../song-entry';
import { SongComponent } from '../song/song.component';
import { SongsService } from '../songs.service';
import { NgForOf, NgIf } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatDialog } from '@angular/material/dialog';
import { AddSongDialogComponent } from '../add-song-dialog/add-song-dialog.component';
import { AddCategoryDialogComponent } from '../add-category-dialog/add-category-dialog/add-category-dialog.component';
import { CurrentSongComponent } from '../current-song/current-song.component';
import { CategoryService } from '../categories.service';
import { WebsocketService } from '../current-song/websocket.service';
import { PlaybackState } from '../current-song/wsdata';
import { PianoRollComponent } from '../piano-roll/piano-roll.component';
import { serverUrl } from '../server-url';
import { EditSongDialogComponent } from '../edit-song-dialog/edit-song-dialog.component';
import { PlaylistsComponent } from '../playlists/playlists.component';
@Component({
  selector: 'app-song-list',
  imports: [CurrentSongComponent, SongComponent, PianoRollComponent, PlaylistsComponent, NgForOf, NgIf, FormsModule],
  templateUrl: './song-list.component.html',
  changeDetection: ChangeDetectionStrategy.Default,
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
  libraryError: string | null = null;
  private searchQuery = '';
  private searchMode = 'all';
  private destroyRef = inject(DestroyRef);
  private dialog = inject(MatDialog);
  constructor(private categoryService: CategoryService) {}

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
  deleteSong(song: SongEntry) {
    if (!confirm(`Delete "${song.title}" from the library?`)) return;
    this.libraryError = null;
    this.songsService.deleteSong(song.id).subscribe({
      next: () => this.refreshSongs(),
      error: response => this.libraryError = response.error?.message ?? 'Unable to delete the song.',
    });
  }

  openEditSongDialog(song: SongEntry) {
    this.dialog.open(EditSongDialogComponent, {
      width: '28rem', maxWidth: 'calc(100vw - 1.5rem)', maxHeight: '90dvh',
      ariaLabelledBy: 'edit-song-heading', data: { song, categories: this.categories },
    }).afterClosed().subscribe(updated => {
      if (updated) this.refreshSongs();
    });
  }

  onSongClicked(song: SongEntry) {
    this.websocket.emit('loadMidi', { midiPath: song.midiPath, paddingUs: this.pianoRoll?.viewportPaddingUs() });
  }

  playPlaylist(options: { id: number; shuffle: boolean; loop: boolean }) {
    this.websocket.emit('playPlaylist', { ...options, paddingUs: this.pianoRoll?.viewportPaddingUs() });
  }

  openAddSongDialog(): void {
    const dialog = this.dialog.open(AddSongDialogComponent, {
      width: '28rem', maxWidth: 'calc(100vw - 1.5rem)', maxHeight: '90dvh', ariaLabelledBy: 'add-song-heading',
    });
    dialog.componentInstance.songAdded.subscribe(() => this.refreshSongs());
  }

  openAddCategoryDialog(): void {
    const dialog = this.dialog.open(AddCategoryDialogComponent, {
      width: '25rem', maxWidth: 'calc(100vw - 1.5rem)', maxHeight: '90dvh', ariaLabelledBy: 'add-category-heading',
    });
    dialog.afterClosed().subscribe(added => {
      if (added) this.refreshCategories();
    });
  }
}
