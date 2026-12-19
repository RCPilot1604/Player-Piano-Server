import { SongEntry } from '../song-entry';
import { VisualizationState } from '../piano-roll/timeline';

export interface PlaybackState {
  song: SongEntry | null;
  tracks: { index: number; name: string; noteCount: number }[];
  selectedTracks: number[];
  state: 'paused' | 'buffering' | 'armed' | 'playing';
  position: number;
  volume: number;
  deviceConnected: boolean;
  freePlayAvailable?: boolean;
  error: string | null;
  visualization?: VisualizationState;
}
