import { HttpClient } from '@angular/common/http';
import {
  AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, EventEmitter,
  HostListener, Input, NgZone, OnChanges, OnDestroy, Output, ViewChild, inject
} from '@angular/core';
import { Subject, Subscription } from 'rxjs';
import { PlaybackClock, Tile, TileIndex, VisualizationState, colors, keys, trackColor } from './timeline';

@Component({
  selector: 'piano-roll',
  templateUrl: './piano-roll.component.html',
  changeDetection: ChangeDetectionStrategy.Default,
  styleUrl: './piano-roll.component.css',
})
export class PianoRollComponent implements OnChanges, AfterViewInit, OnDestroy {
  @Input() apiBase = '';
  @Input() state: VisualizationState | null = null;
  @Input() freePlayAvailable = false;
  @Output() freePlayKey = new EventEmitter<{ note: number; pressed: boolean }>();
  readonly positionFrames = new Subject<number>();
  @ViewChild('roll', { static: true }) private roll!: ElementRef<HTMLCanvasElement>;
  @ViewChild('keyboard', { static: true }) private keyboard!: ElementRef<HTMLCanvasElement>;
  @ViewChild('viewport', { static: true }) private viewport!: ElementRef<HTMLDivElement>;

  private readonly http = inject(HttpClient);
  private readonly zone = inject(NgZone);
  private readonly clock = new PlaybackClock();
  private index = new TileIndex();
  private subscribedRevision: string | null = null;
  private tilesRequest?: Subscription;
  private resize?: ResizeObserver;
  private frame: number | null = null;
  private initialized = false;
  private zoom = 1;
  private timelineId: string | null = null;
  private timelineZoom = 1;
  private centeredOnMobile = false;
  private trackColors = colors;
  private guideColor = '#9bc9f52b';
  private strikeColor = '#91c9ff';
  private readonly pointerKeys = new Map<number, number>();
  private readonly pressedKeys = new Map<number, number>();
  private motionPreference?: MediaQueryList;
  status = '';

  ngAfterViewInit() {
    this.initialized = true;
    const stage = getComputedStyle(this.roll.nativeElement);
    this.trackColors = [stage.getPropertyValue('--lead-tile').trim() || colors[0], ...colors.slice(1)];
    this.guideColor = stage.getPropertyValue('--stage-line').trim() || this.guideColor;
    this.strikeColor = stage.getPropertyValue('--stage-strike').trim() || this.strikeColor;
    this.zone.runOutsideAngular(() => {
      this.motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
      this.motionPreference.addEventListener('change', this.invalidate);
      this.resize = new ResizeObserver(() => this.invalidate());
      this.resize.observe(this.roll.nativeElement);
      this.resize.observe(this.keyboard.nativeElement);
      this.viewport.nativeElement.addEventListener('scroll', this.invalidate, { passive: true });
    });
    this.invalidate();
  }

  ngOnChanges() {
    if (!this.freePlayAvailable) this.releaseAllKeys();
    this.clock.update(this.state, performance.now());
    const timelineId = this.state?.timelineId ?? null;
    if (timelineId !== this.timelineId) {
      this.timelineId = timelineId;
      this.timelineZoom = this.zoom;
    }
    const revision = this.state?.revision ?? null;
    if (revision !== this.subscribedRevision) {
      this.tilesRequest?.unsubscribe();
      this.subscribedRevision = revision;
      this.index = new TileIndex();
      this.status = revision ? 'Loading note tiles…' : '';
      if (revision) {
        const url = this.apiBase.replace(/\/$/, '') + '/api/visualization/tiles/' + encodeURIComponent(revision);
        this.tilesRequest = this.http.get<{ revision: string; tiles: Tile[] }>(url).subscribe({
          next: result => {
            if (this.state?.revision !== revision || result.revision !== revision) return;
            this.index = new TileIndex(Array.isArray(result.tiles) ? result.tiles : [], this.state.durationMs);
            this.status = '';
            this.invalidate();
          },
          error: () => {
            if (this.state?.revision === revision) this.status = 'Note tiles are unavailable.';
          },
        });
      }
    }
    this.invalidate();
  }

  setZoom(value: string) {
    this.zoom = Number(value);
    this.invalidate();
  }

  viewportPaddingUs() {
    const height = this.roll.nativeElement.clientHeight;
    if (!height) return undefined;
    return Math.min(30_000_000, Math.round(height / this.tileScale(height) * 1000));
  }

  private tileScale(height: number) {
    const paddingMs = this.state?.paddingMs;
    return paddingMs ? height / paddingMs * (this.zoom / this.timelineZoom) : 0.2 * this.zoom;
  }

  pressKey(event: PointerEvent) {
    if (!this.freePlayAvailable || event.button !== 0 || this.pointerKeys.has(event.pointerId)) return;
    const canvas = this.keyboard.nativeElement;
    const box = canvas.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width;
    const eligible = (key: typeof keys[number]) => x >= key.left && x < key.left + key.width;
    const black = event.clientY - box.top < box.height * 0.62 && keys.find(key => key.black && eligible(key));
    const selected = black || keys.find(key => !key.black && eligible(key));
    if (!selected) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    this.pointerKeys.set(event.pointerId, selected.note);
    if (!this.pressedKeys.has(selected.note)) {
      this.pressedKeys.set(selected.note, performance.now());
      this.freePlayKey.emit({ note: selected.note, pressed: true });
      this.invalidate();
    }
  }

  releaseKey(event: PointerEvent) {
    const note = this.pointerKeys.get(event.pointerId);
    if (note === undefined) return;
    this.pointerKeys.delete(event.pointerId);
    if (Array.from(this.pointerKeys.values()).includes(note)) return;
    this.pressedKeys.delete(note);
    this.freePlayKey.emit({ note, pressed: false });
    this.invalidate();
  }

  @HostListener('window:blur')
  @HostListener('window:pagehide')
  releaseAllKeys() {
    this.pointerKeys.clear();
    for (const note of this.pressedKeys.keys()) this.freePlayKey.emit({ note, pressed: false });
    this.pressedKeys.clear();
    this.invalidate();
  }

  ngOnDestroy() {
    this.initialized = false;
    this.releaseAllKeys();
    this.tilesRequest?.unsubscribe();
    this.resize?.disconnect();
    this.motionPreference?.removeEventListener('change', this.invalidate);
    this.viewport.nativeElement.removeEventListener('scroll', this.invalidate);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.positionFrames.complete();
  }

  private invalidate = () => {
    if (!this.initialized || this.frame !== null) return;
    this.zone.runOutsideAngular(() => {
      this.frame = requestAnimationFrame(now => {
        this.frame = null;
        const position = this.clock.at(now);
        const duration = this.state?.durationMs ?? 0;
        this.positionFrames.next(duration ? 100 * position / duration : 0);
        this.render(now, position);
        if (this.clock.advancing(now) || (this.pressedKeys.size && !this.motionPreference?.matches)) {
          this.invalidate();
        }
      });
    });
  };

  private surface(canvas: HTMLCanvasElement) {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const dpr = devicePixelRatio || 1;
    const backingWidth = Math.round(width * dpr);
    const backingHeight = Math.round(height * dpr);
    if (canvas.width !== backingWidth) canvas.width = backingWidth;
    if (canvas.height !== backingHeight) canvas.height = backingHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx || !width || !height) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return { width, height, ctx };
  }

  private render(now: number, position: number) {
    const roll = this.surface(this.roll.nativeElement);
    const keyboard = this.surface(this.keyboard.nativeElement);
    if (!roll || !keyboard) return;
    const viewport = this.viewport.nativeElement;
    if (!this.centeredOnMobile && viewport.scrollWidth > viewport.clientWidth) {
      const middleC = keys[60 - 21];
      viewport.scrollLeft = roll.width * (middleC.left + middleC.width / 2) - viewport.clientWidth / 2;
      this.centeredOnMobile = true;
    }
    const left = viewport.scrollLeft;
    const right = left + viewport.clientWidth;
    const scale = this.tileScale(roll.height);
    const horizon = position + roll.height / scale;
    const playing = this.clock.advancing(now);
    const start = this.state?.startMs ?? 0;

    const whiteFace = keyboard.ctx.createLinearGradient(0, 0, 0, keyboard.height);
    whiteFace.addColorStop(0, '#c9b494');
    whiteFace.addColorStop(0.35, '#fff5db');
    whiteFace.addColorStop(1, '#eddbc0');
    const blackFace = keyboard.ctx.createLinearGradient(0, 0, 0, keyboard.height * 0.62);
    blackFace.addColorStop(0, '#170f0d');
    blackFace.addColorStop(0.78, '#3c2c24');
    blackFace.addColorStop(1, '#201411');

    for (const key of keys) {
      if (key.note % 12 !== 0) continue;
      const x = Math.round(key.left * roll.width);
      if (x < left || x > right) continue;
      roll.ctx.fillStyle = this.guideColor;
      roll.ctx.fillRect(x, 0, 1, roll.height);
    }

    for (const black of [false, true]) {
      keys.forEach((key, index) => {
        if (key.black !== black) return;
        const x = key.left * roll.width;
        const width = key.width * roll.width;
        if (x + width < left || x > right) return;

        let active: Tile | undefined;
        this.index.visit(index, position, horizon, tile => {
          if (playing && tile.startMs >= start && tile.startMs <= position &&
              (!active || tile.startMs >= active.startMs)) active = tile;
          const bottom = roll.height - (Math.max(position, tile.startMs) - position) * scale;
          const top = Math.max(0, roll.height - (tile.endMs - position) * scale);
          this.drawTile(roll.ctx, x + 1, top, width - 2, bottom - top, tile);
        });

        const keyX = key.left * keyboard.width;
        const keyWidth = key.width * keyboard.width;
        const height = black ? keyboard.height * 0.62 : keyboard.height;
        const ctx = keyboard.ctx;
        const pressedAt = this.pressedKeys.get(key.note);
        if (pressedAt !== undefined) ctx.fillStyle = this.trackColors[0];
        else if (active) ctx.fillStyle = active.track < this.trackColors.length
          ? this.trackColors[active.track] : trackColor(active.track);
        else ctx.fillStyle = black ? blackFace : whiteFace;
        ctx.fillRect(keyX, 0, keyWidth, height);
        if (pressedAt !== undefined && !this.motionPreference?.matches) {
          this.drawKeyShimmer(ctx, keyX, keyWidth, height, Math.max(0, now - pressedAt));
        }
        ctx.strokeStyle = black ? '#654b39' : '#a68d6e';
        ctx.strokeRect(keyX + 0.5, 0, keyWidth - 1, height - 0.5);
        ctx.fillStyle = black ? '#0009' : '#7b563754';
        ctx.fillRect(keyX + 1, height - 4, keyWidth - 2, 4);

        if (key.note % 12 === 0) {
          ctx.fillStyle = '#493325';
          ctx.font = '10px system-ui';
          ctx.textAlign = 'center';
          ctx.fillText('C' + (key.note / 12 - 1), keyX + keyWidth / 2, height - 10);
        }
      });
    }
    roll.ctx.globalAlpha = 1;
    roll.ctx.fillStyle = this.strikeColor;
    roll.ctx.fillRect(0, roll.height - 2, roll.width, 2);
  }

  private drawKeyShimmer(ctx: CanvasRenderingContext2D, x: number, width: number, height: number, elapsed: number) {
    // Let the highlight travel beyond both ends of the key for a seamless repeat.
    const progress = (elapsed % 850) / 850;
    const center = height * (progress * 1.6 - 0.3);
    const halfBand = height * 0.22;
    const shimmer = ctx.createLinearGradient(x, center - halfBand, x + width * 0.6, center + halfBand);
    shimmer.addColorStop(0, '#fff5dc00');
    shimmer.addColorStop(0.4, '#fff5dc4d');
    shimmer.addColorStop(0.5, '#fffdf0ba');
    shimmer.addColorStop(0.63, '#fff5dc38');
    shimmer.addColorStop(1, '#fff5dc00');
    ctx.fillStyle = shimmer;
    ctx.fillRect(x, 0, width, height);
  }

  private drawTile(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, tile: Tile) {
    const faceHeight = Math.max(1, height);
    const radius = Math.min(3, width / 3, faceHeight / 2);
    ctx.globalAlpha = 0.64 + tile.velocity / 360;
    ctx.beginPath();
    ctx.roundRect(x, y, width, faceHeight, radius);
    ctx.fillStyle = tile.track < this.trackColors.length
      ? this.trackColors[tile.track] : trackColor(tile.track);
    ctx.fill();
    ctx.strokeStyle = '#2d160ec9';
    ctx.stroke();

    if (faceHeight >= 4) {
      ctx.fillStyle = '#fff8';
      ctx.fillRect(x + 2, y + 1, width - 4, 1);
      ctx.fillStyle = '#391c1048';
      ctx.fillRect(x + 1, y + faceHeight - 2, width - 2, 1);
      ctx.fillRect(x + width - 2, y + 2, 1, faceHeight - 4);
    }
  }
}
