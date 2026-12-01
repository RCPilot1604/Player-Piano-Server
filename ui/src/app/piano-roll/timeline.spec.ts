import { keys, PlaybackClock, Tile, TileIndex, VisualizationState } from './timeline';

const tile = (startMs: number, endMs: number, note = 60): Tile =>
  ({ note, startMs, endMs, velocity: 80, track: 0 });

describe('falling tile timeline', () => {
  it('keeps overlaps and uses an exclusive release boundary', () => {
    const index = new TileIndex([tile(2, 250), tile(4, 20), tile(20, 90), tile(30, 40)]);
    const hits: number[] = [];
    index.visit(60 - 21, 20, 40, event => hits.push(event.startMs));
    expect(hits).toEqual([2, 20, 30]);
  });

  it('includes both end keys and discards malformed tiles', () => {
    const index = new TileIndex([tile(0, 50, 21), tile(0, 50, 108), tile(0, 50, 109), tile(10, NaN)]);
    const hits: number[] = [];
    keys.forEach((key, i) => index.visit(i, 0, 10, event => hits.push(event.note)));
    expect(hits).toEqual([21, 108]);
    expect(keys[0].black).toBeFalse();
    expect(keys[1].black).toBeTrue();
    expect(keys[87].left + keys[87].width).toBeCloseTo(1);
  });

  it('interpolates, bounds extrapolation and snaps to a seek or pause', () => {
    const clock = new PlaybackClock();
    const state: VisualizationState = {
      revision: 'a', playing: true, startMs: 0, positionMs: 20, durationMs: 1000, epoch: 1,
    };
    clock.update(state, 100);
    expect(clock.at(140)).toBe(60);
    expect(clock.at(600)).toBe(520);
    clock.update({ ...state, positionMs: 5, startMs: 5, epoch: 2 }, 600);
    expect(clock.at(620)).toBe(25);
    clock.update({ ...state, playing: false, positionMs: 25, epoch: 2 }, 620);
    expect(clock.at(800)).toBe(25);
  });

  it('keeps moving through delayed reports and never jumps backwards during the same run', () => {
    const clock = new PlaybackClock();
    const state: VisualizationState = {
      revision: 'a', playing: true, startMs: 0, positionMs: 0, durationMs: 3000, epoch: 1, throughMs: 750,
    };
    clock.update(state, 0);
    expect(clock.at(450)).toBe(450);
    clock.update({ ...state, positionMs: 290, throughMs: 1040 }, 450);
    expect(clock.at(450)).toBe(450);
    expect(clock.at(550)).toBe(525);
    expect(clock.at(1800)).toBe(1040);
    expect(clock.advancing(1800)).toBeFalse();

    clock.update({ ...state, positionMs: 1350, throughMs: 2100 }, 1800);
    expect(clock.at(1800)).toBe(1040);
    expect(clock.at(1900)).toBeGreaterThan(1140);
    clock.update({ ...state, positionMs: 700, playing: false }, 1900);
    expect(clock.at(2200)).toBe(700);
  });
});
