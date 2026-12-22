import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, OnInit, output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { catchError, EMPTY, merge, startWith, Subject, switchMap } from 'rxjs';
import { WebsocketService } from '../current-song/websocket.service';
import { serverUrl } from '../server-url';
import { SongEntry } from '../song-entry';

interface Playlist {
  id: number;
  name: string;
  songIds: number[];
}

@Component({
  selector: 'app-playlists',
  imports: [FormsModule],
  templateUrl: './playlists.component.html',
  styleUrl: './playlists.component.css',
  changeDetection: ChangeDetectionStrategy.Default,
})
export class PlaylistsComponent implements OnInit {
  readonly songs = input.required<SongEntry[]>();
  readonly deviceConnected = input(false);
  readonly playRequested = output<{ id: number; shuffle: boolean; loop: boolean }>();
  readonly songsById = computed(() => new Map(this.songs().map(song => [song.id, song])));
  private readonly http = inject(HttpClient);
  private readonly socket = inject(WebsocketService);
  private readonly url = `${serverUrl('http')}/api/playlists`;
  private readonly refresh = new Subject<void>();
  private readonly destroyRef = inject(DestroyRef);

  playlists: Playlist[] = [];
  selectedId: number | null = null;
  editor: Omit<Playlist, 'id'> & { id?: number } | null = null;
  shuffle = false;
  loop = false;
  saving = false;
  loadError: string | null = null;
  error: string | null = null;

  get selectedPlaylist() {
    return this.playlists.find(playlist => playlist.id === this.selectedId);
  }

  ngOnInit() {
    merge(this.refresh, this.socket.fromEvent('connect'), this.socket.fromEvent('playlistsChanged')).pipe(
      startWith(undefined),
      switchMap(() => this.http.get<Playlist[]>(this.url).pipe(
        catchError(() => {
          this.loadError = 'Unable to load playlists.';
          return EMPTY;
        }),
      )),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe(playlists => {
      this.loadError = null;
      this.playlists = playlists;
      if (!this.selectedPlaylist) this.selectedId = null;
    });
  }

  retry() {
    this.refresh.next();
  }

  select(value: string) {
    this.selectedId = value ? Number(value) : null;
    this.error = null;
  }

  edit(playlist?: Playlist) {
    this.editor = playlist
      ? { ...playlist, songIds: [...playlist.songIds] }
      : { name: '', songIds: [] };
    this.error = null;
  }

  cancel() {
    this.editor = null;
    this.error = null;
  }

  addSong(select: HTMLSelectElement) {
    const id = Number(select.value);
    if (!this.editor || !this.songsById().has(id) || this.editor.songIds.includes(id)) return;
    this.editor.songIds.push(id);
    select.value = '';
  }

  moveSong(index: number, offset: number) {
    const ids = this.editor?.songIds;
    const target = index + offset;
    if (!ids || target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
  }

  save() {
    if (!this.editor || this.saving) return;
    const { id, name, songIds } = this.editor;
    if (!name.trim()) {
      this.error = 'Enter a playlist name.';
      return;
    }
    const details = { name: name.trim(), songIds };
    const request = id === undefined
      ? this.http.post<Playlist>(this.url, details)
      : this.http.patch<Playlist>(`${this.url}/${id}`, details);
    this.saving = true;
    this.error = null;
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: playlist => {
        this.playlists = this.playlists.some(entry => entry.id === playlist.id)
          ? this.playlists.map(entry => entry.id === playlist.id ? playlist : entry)
          : [...this.playlists, playlist];
        this.selectedId = playlist.id;
        this.editor = null;
        this.saving = false;
        this.refresh.next();
      },
      error: error => this.showError(error, 'Unable to save the playlist.'),
    });
  }

  remove(playlist: Playlist) {
    if (this.saving || !confirm(`Delete playlist "${playlist.name}"?`)) return;
    this.saving = true;
    this.error = null;
    this.http.delete(`${this.url}/${playlist.id}`).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.playlists = this.playlists.filter(entry => entry.id !== playlist.id);
        this.selectedId = null;
        this.saving = false;
        this.refresh.next();
      },
      error: error => this.showError(error, 'Unable to delete the playlist.'),
    });
  }

  play(playlist: Playlist) {
    this.playRequested.emit({ id: playlist.id, shuffle: this.shuffle, loop: this.loop });
  }

  private showError(response: HttpErrorResponse, fallback: string) {
    this.saving = false;
    this.error = response.error?.message ?? fallback;
  }
}
