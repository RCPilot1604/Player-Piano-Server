import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PianoRollComponent } from './piano-roll.component';
import { VisualizationState } from './timeline';

describe('PianoRollComponent', () => {
  it('paints a held key in the tile color and animates its highlight until release', async () => {
    TestBed.configureTestingModule({
      imports: [PianoRollComponent],
      providers: [provideHttpClient()],
    });
    const motionAllowed = window.matchMedia('not all');
    spyOn(window, 'matchMedia').and.returnValue(motionAllowed);
    const fixture = TestBed.createComponent(PianoRollComponent);
    const host: HTMLElement = fixture.nativeElement;
    host.style.setProperty('--lead-tile', '#2468ac');
    fixture.componentRef.setInput('freePlayAvailable', true);
    fixture.detectChanges();

    const canvas = host.querySelector<HTMLCanvasElement>('.keyboard')!;
    const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await nextFrame();
    host.querySelector<HTMLElement>('.viewport')!.scrollLeft = 0;
    const bounds = canvas.getBoundingClientRect();
    const pointer = { pointerId: 1, clientX: bounds.left + bounds.width / 104, clientY: bounds.bottom - 1 };
    spyOn(canvas, 'setPointerCapture');
    const ctx = canvas.getContext('2d')!;
    const gradients = spyOn(ctx, 'createLinearGradient').and.callThrough();
    const keyColor = () => Array.from(ctx.getImageData(
      Math.floor(canvas.width / 104), Math.floor(canvas.height * 0.8), 1, 1,
    ).data);

    canvas.dispatchEvent(new PointerEvent('pointerdown', pointer));
    await nextFrame();
    expect(keyColor()).toEqual([36, 104, 172, 255]);
    expect(gradients.calls.count()).toBeGreaterThanOrEqual(3);
    const initialHighlight = gradients.calls.mostRecent().args;
    await nextFrame();
    expect(gradients.calls.mostRecent().args).not.toEqual(initialHighlight);

    canvas.dispatchEvent(new PointerEvent('pointerup', pointer));
    gradients.calls.reset();
    await nextFrame();
    expect(keyColor()).not.toEqual([36, 104, 172, 255]);
    expect(gradients.calls.count()).toBe(2);
    fixture.destroy();
  });

  it('cancels a previous score request and clears the score on disconnect', () => {
    TestBed.configureTestingModule({
      imports: [PianoRollComponent],
      providers: [provideHttpClient(withXhr()), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(PianoRollComponent);
    const http = TestBed.inject(HttpTestingController);
    const state: VisualizationState = {
      revision: 'old', positionMs: 0, durationMs: 500, startMs: 0, epoch: 1, playing: false,
    };
    fixture.componentRef.setInput('state', state);
    fixture.detectChanges();
    const obsolete = http.expectOne('/api/visualization/tiles/old');
    fixture.componentRef.setInput('state', { ...state, revision: 'new', epoch: 2 });
    fixture.detectChanges();
    expect(obsolete.cancelled).toBeTrue();
    http.expectOne('/api/visualization/tiles/new').flush({ revision: 'new', tiles: [] });
    fixture.componentRef.setInput('state', null);
    fixture.detectChanges();
    expect(fixture.componentInstance.status).toBe('');
    fixture.destroy();
    http.verify();
  });

  it('draws a padded note entering through the top at the same viewport fraction after resizing', async () => {
    TestBed.configureTestingModule({
      imports: [PianoRollComponent],
      providers: [provideHttpClient(withXhr()), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(PianoRollComponent);
    const roll = fixture.nativeElement.querySelector('.notes') as HTMLCanvasElement;
    const paths = spyOn(roll.getContext('2d')!, 'roundRect').and.callThrough();
    fixture.componentInstance.setZoom('1.5');
    const state: VisualizationState = {
      revision: 'padded', timelineId: 'song', paddingMs: 800, durationMs: 2000,
      positionMs: 200, startMs: 0, epoch: 1, playing: false,
    };
    fixture.componentRef.setInput('state', state);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/visualization/tiles/padded').flush({
      revision: 'padded', tiles: [{ note: 60, startMs: 800, endMs: 1200, velocity: 80, track: 0 }],
    });

    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await frame();
    let [, top, , height] = paths.calls.mostRecent().args;
    expect(top).toBe(0);
    expect(height / roll.clientHeight).toBeCloseTo(0.25);
    roll.style.height = '350px';
    paths.calls.reset();
    fixture.componentRef.setInput('state', { ...state, epoch: 2 });
    fixture.detectChanges();
    await frame();
    [, top, , height] = paths.calls.mostRecent().args;
    expect(top).toBe(0);
    expect(height / roll.clientHeight).toBeCloseTo(0.25);
    fixture.destroy();
  });
});
