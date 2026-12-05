import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PianoRollComponent } from './piano-roll.component';
import { VisualizationState } from './timeline';

describe('PianoRollComponent', () => {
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
});
