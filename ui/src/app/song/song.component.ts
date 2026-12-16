import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { SongEntry } from '../song-entry';

@Component({
  selector: 'app-song',
  template: `
    <button type="button" [attr.aria-pressed]="selected" (click)="songClicked.emit(song)">
      <span class="song-title">{{ song.title }}</span>
      <span class="song-meta">
        {{ song.composer }} · {{ song.category }}
        @if (song.catalog; as catalog) { · {{ catalog.year }} }
      </span>
    </button>
  `,
  changeDetection: ChangeDetectionStrategy.Default,
  styleUrl: './song.component.css',
})
export class SongComponent {
  @Input({ required: true }) song!: SongEntry;
  @Input() selected = false;
  @Output() songClicked = new EventEmitter<SongEntry>();
}
