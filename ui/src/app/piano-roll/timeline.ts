export interface Tile {
  note: number;
  startMs: number;
  endMs: number;
  velocity: number;
  track: number;
}

export interface VisualizationState {
  revision: string | null;
  positionMs: number;
  durationMs: number;
  startMs: number;
  epoch: number;
  playing: boolean;
}

export const colors = ['#57bf91', '#5db7e9', '#ecb66f', '#a99ae9', '#ec8194', '#71cbd0'];

export const keys = (() => {
  const layout = [];
  let whites = 0;
  for (let note = 21; note <= 108; note++) {
    const black = [1, 3, 6, 8, 10].includes(note % 12);
    layout.push({ note, black, left: black ? whites - 0.31 : whites, width: black ? 0.62 : 1 });
    if (!black) whites++;
  }
  return layout.map(key => ({ ...key, left: key.left / whites, width: key.width / whites }));
})();

export function validTile(tile: Tile, durationMs: number): boolean {
  return !!tile && Number.isInteger(tile.note) && tile.note >= 21 && tile.note <= 108 &&
    Number.isFinite(tile.startMs) && Number.isFinite(tile.endMs) && tile.startMs >= 0 &&
    tile.endMs > tile.startMs && tile.endMs <= durationMs &&
    Number.isInteger(tile.velocity) && tile.velocity >= 1 && tile.velocity <= 127 &&
    Number.isInteger(tile.track) && tile.track >= 0;
}

export class TileIndex {
  private lanes = keys.map(() => ({ tiles: [] as Tile[], ends: [] as number[] }));

  constructor(tiles: Tile[] = [], durationMs = Infinity) {
    for (const tile of tiles) {
      if (validTile(tile, durationMs)) this.lanes[tile.note - 21].tiles.push(tile);
    }
    for (const lane of this.lanes) {
      lane.tiles.sort((left, right) => left.startMs - right.startMs);
      let end = 0;
      lane.ends = lane.tiles.map(tile => end = Math.max(end, tile.endMs));
    }
  }

  visit(index: number, position: number, horizon: number, callback: (tile: Tile) => void) {
    const { ends, tiles } = this.lanes[index];
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ends[mid] <= position) lo = mid + 1;
      else hi = mid;
    }
    for (let at = lo; at < tiles.length && tiles[at].startMs <= horizon; at++) {
      if (tiles[at].endMs > position) callback(tiles[at]);
    }
  }
}

export class PlaybackClock {
  private state: VisualizationState | null = null;
  private receivedAt = 0;
  private correction = 0;

  update(state: VisualizationState | null, now: number) {
    const previous = this.state;
    const before = this.at(now);
    const continuous = previous?.playing && state?.playing &&
      previous.revision === state.revision && previous.epoch === state.epoch &&
      now - this.receivedAt <= 250;
    const difference = before - (state?.positionMs ?? 0);
    this.correction = continuous && Math.abs(difference) < 100 ? difference : 0;
    this.state = state;
    this.receivedAt = now;
  }

  at(now: number): number {
    if (!this.state) return 0;
    const elapsed = this.state.playing ? Math.max(0, Math.min(250, now - this.receivedAt)) : 0;
    const position = this.state.positionMs + elapsed + this.correction * (1 - elapsed / 250);
    return Math.min(this.state.durationMs, Math.max(0, position));
  }

  advancing(now: number): boolean {
    return !!this.state?.playing && now - this.receivedAt <= 250 && this.at(now) < this.state.durationMs;
  }
}
