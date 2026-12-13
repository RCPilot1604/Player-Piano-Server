import { DOCUMENT } from '@angular/common';
import { afterNextRender, Component, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { serverUrl } from './server-url';
import { SongListComponent } from './song-list/song-list.component';

type Appearance = 'system' | 'light' | 'dark';
const appearanceKey = 'player-piano.appearance';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, SongListComponent],
  templateUrl: './app.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './app.component.css'
})
export class AppComponent {
  private readonly document = inject(DOCUMENT);
  readonly appearance = signal<Appearance>('system');
  readonly calibrationUrl = signal<string | null>(null);

  constructor() {
    afterNextRender(() => this.calibrationUrl.set(serverUrl('http') + '/calibration'));
    try {
      const saved = this.document.defaultView?.localStorage.getItem(appearanceKey);
      if (saved === 'light' || saved === 'dark') this.applyAppearance(saved);
    } catch {
      // The system setting remains available when browser storage is blocked.
    }
  }

  setAppearance(value: string) {
    if (value !== 'system' && value !== 'light' && value !== 'dark') return;
    this.applyAppearance(value);
    try {
      this.document.defaultView?.localStorage.setItem(appearanceKey, value);
    } catch {
      // The choice still applies until the page closes.
    }
  }

  private applyAppearance(value: Appearance) {
    this.appearance.set(value);
    this.document.documentElement.dataset['appearance'] = value;
  }
}
