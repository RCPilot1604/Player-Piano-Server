import { Component, ElementRef, Input, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { NgIf } from '@angular/common';
import { WebsocketService } from './websocket.service';
import { PlaybackState } from './wsdata';
import { SongsService } from '../songs.service';
import { trackColor } from '../piano-roll/timeline';

@Component({
  selector: 'app-current-song',
  standalone: true,
  imports: [NgIf],
  templateUrl: './current-song.component.html',
  changeDetection: ChangeDetectionStrategy.Default,
  styleUrls: ['./current-song.component.css']
})
export class CurrentSongComponent {
  @Input() playback: PlaybackState | null = null;
  @ViewChild('position') private position?: ElementRef<HTMLInputElement>;
  private socket = inject(WebsocketService);
  songs = inject(SongsService);

  playableTracks() {
    return this.playback?.tracks.filter(track => track.noteCount > 0) ?? [];
  }

  trackColor = trackColor;

  togglePlayPause() {
    if (this.playback?.state === 'paused') {
      const clientPlayEpochUs = Math.round((performance.timeOrigin + performance.now()) * 1000);
      this.socket.emit('play', { clientPlayEpochUs });
    } else {
      this.socket.emit('pause', '');
    }
  }

  toggleSongLoop() {
    this.socket.emit('setSongLoop', !this.playback?.songLoop);
  }

  setVolume(volume: string) {
    this.socket.emit('volume', volume);
  }

  seekTo(position: string) {
    this.socket.emit('seek', Number(position));
  }

  setTrack(index: number, checked: boolean) {
    const selected = new Set(this.playback?.selectedTracks ?? []);
    if (checked) selected.add(index);
    else selected.delete(index);
    if (selected.size) this.socket.emit('selectTracks', [...selected]);
  }

  showPosition(percent: number) {
    const slider = this.position?.nativeElement;
    if (this.playback?.visualization && slider && !slider.matches(':active')) {
      slider.valueAsNumber = percent;
    }
  }
}
