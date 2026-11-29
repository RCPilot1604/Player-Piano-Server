import { SongEntry } from '../song-entry';

export interface PlaybackState {
  song: SongEntry | null;
  state: 'paused' | 'buffering' | 'armed' | 'playing';
  position: number;
  volume: number;
  deviceConnected: boolean;
  error: string | null;
}
