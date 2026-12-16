import { Component, EventEmitter, Output, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { NgIf, NgForOf } from '@angular/common';
import { MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { SongsService } from '../songs.service';
import { CategoryService } from '../categories.service';

@Component({
  selector: 'app-add-song-dialog',
  imports: [ReactiveFormsModule, NgIf, NgForOf, MatSnackBarModule],
  template: `
    <div class="library-dialog">
      <h2 id="add-song-heading">Add song</h2>
      <form [formGroup]="newSongForm" (ngSubmit)="addNewSong()">
        <label for="title">Song title</label>
        <input type="text" id="title" formControlName="title" required>
        <label for="composer">Composer</label>
        <input type="text" id="composer" formControlName="composer" required>
        <label for="category">Category</label>
        <select id="category" formControlName="category" required>
          <option value="" disabled>Choose a category</option>
          <option *ngFor="let category of categories" [value]="category">{{ category }}</option>
        </select>
        <label for="midiFile">MIDI file</label>
        <input type="file" id="midiFile" accept=".mid,.midi" (change)="onFileSelected($event)" required>
        <p *ngIf="formError" class="error" role="alert">{{ formError }}</p>
        <p *ngIf="fileError" class="error" role="alert">{{ fileError }}</p>
        <div class="dialog-actions">
          <button type="button" (click)="onCancel()">Cancel</button>
          <button class="primary" type="submit">Save</button>
        </div>
      </form>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Default,
  styleUrl: './add-song-dialog.component.css',
})
export class AddSongDialogComponent {
  newSongForm = new FormGroup({
    title: new FormControl('', { nonNullable: true }),
    composer: new FormControl('', { nonNullable: true }),
    category: new FormControl('', { nonNullable: true }),
  });

  categories: string[] = [];
  selectedFile: File | null = null;
  fileError: string | null = null;
  formError: string | null = null;

  @Output() songAdded = new EventEmitter();

  constructor(
    private songsService: SongsService,
    private categoryService: CategoryService,
    private dialogRef: MatDialogRef<AddSongDialogComponent>,
    private snackBar: MatSnackBar
  ) {}

  ngOnInit() {
    this.categoryService.getCategories().subscribe(data => this.categories = data);
  }

  addNewSong(): void {
    if (!this.newSongForm.valid || !this.selectedFile) {
      this.formError = 'Please fill out all fields and upload a MIDI file.';
      return;
    }

    this.formError = null;
    const { title, composer, category } = this.newSongForm.getRawValue();
    const formData = new FormData();
    formData.append('title', title);
    formData.append('composer', composer);
    formData.append('category', category);
    formData.append('midiPath', this.selectedFile.name);
    formData.append('midiFile', this.selectedFile);
    this.songsService.addSong(formData).subscribe({
      next: () => {
        this.snackBar.open('Song added successfully!', 'Close', { duration: 3000 });
        this.songAdded.emit();
        this.dialogRef.close();
      },
      error: response => {
        this.formError = response.error?.message ?? 'Unable to add the song.';
      },
    });
  }

  onCancel(): void {
    this.dialogRef.close();
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    this.selectedFile = file;
    this.fileError = null;

    if (file && !/\.midi?$/i.test(file.name)) {
      this.selectedFile = null;
      this.fileError = 'Invalid file type. Only .mid and .midi files are allowed.';
      input.value = '';
    }
  }
}
