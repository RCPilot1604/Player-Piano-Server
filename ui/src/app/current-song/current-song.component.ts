import { Component, Input, inject } from '@angular/core';
import { NgIf } from '@angular/common';
import { WebsocketService } from './websocket.service';
import { PlaybackState } from './wsdata';
import { SongsService } from '../songs.service';

@Component({
  selector: 'app-current-song',
  standalone: true,
  imports: [NgIf],
  templateUrl: './current-song.component.html',
  styleUrls: ['./current-song.component.css']
})
export class CurrentSongComponent {
  @Input() playback: PlaybackState | null = null;
  private socket = inject(WebsocketService);
  songs = inject(SongsService);

  togglePlayPause() {
    if (this.playback?.state === 'paused') {
      const clientPlayEpochUs = Math.round((performance.timeOrigin + performance.now()) * 1000);
      this.socket.emit('play', { clientPlayEpochUs });
    } else {
      this.socket.emit('pause', '');
    }
  }

  setVolume(volume: string) {
    this.socket.emit('volume', volume);
  }

  seekTo(position: string) {
    this.socket.emit('seek', Number(position));
  }
}
