import { ChangeDetectionStrategy, Component, Inject } from '@angular/core';
import { NgForOf, NgIf } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { SongEntry } from '../song-entry';
import { SongsService } from '../songs.service';

@Component({
  selector: 'app-edit-song-dialog',
  imports: [ReactiveFormsModule, NgForOf, NgIf],
  template: `
    <div class="library-dialog">
      <h2 id="edit-song-heading">Edit song</h2>
      <form [formGroup]="form" (ngSubmit)="save()">
        <label for="edit-title">Song title</label>
        <input id="edit-title" formControlName="title" maxlength="200" required>
        <label for="edit-composer">Composer</label>
        <input id="edit-composer" formControlName="composer" maxlength="200" required>
        <label for="edit-category">Category</label>
        <select id="edit-category" formControlName="category" required>
          <option *ngFor="let category of data.categories" [value]="category">{{ category }}</option>
        </select>
        <p *ngIf="error" class="error" role="alert">{{ error }}</p>
        <div class="dialog-actions">
          <button type="button" (click)="dialogRef.close()">Cancel</button>
          <button class="primary" type="submit" [disabled]="saving">Save changes</button>
        </div>
      </form>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Default,
})
export class EditSongDialogComponent {
  form = new FormGroup({
    title: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(200)] }),
    composer: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(200)] }),
    category: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });
  error: string | null = null;
  saving = false;

  constructor(
    @Inject(MAT_DIALOG_DATA) public data: { song: SongEntry; categories: string[] },
    public dialogRef: MatDialogRef<EditSongDialogComponent>,
    private songsService: SongsService,
  ) {
    this.form.setValue({ title: data.song.title, composer: data.song.composer, category: data.song.category });
  }

  save() {
    if (this.form.invalid || !this.form.value.title?.trim() || !this.form.value.composer?.trim()) {
      this.error = 'Enter a title, composer, and category.';
      return;
    }
    this.saving = true;
    this.error = null;
    this.songsService.updateSong(this.data.song.id, this.form.getRawValue()).subscribe({
      next: () => this.dialogRef.close(true),
      error: response => {
        this.saving = false;
        this.error = response.error?.message ?? 'Unable to save the song.';
      },
    });
  }
}
