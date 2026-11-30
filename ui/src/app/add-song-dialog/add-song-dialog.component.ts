import { Component, EventEmitter, Output } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule} from '@angular/forms';
import { SongsService } from '../songs.service';
import { CategoryService } from '../categories.service';
import { MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { NgIf, NgForOf } from '@angular/common';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatToolbar, MatToolbarRow } from '@angular/material/toolbar';
import { MatDialogContent, MatDialogActions } from '@angular/material/dialog';
import { MatSelectModule } from '@angular/material/select';
import { MatButton } from '@angular/material/button';

@Component({
  selector: 'app-add-song-dialog',
  imports: [ReactiveFormsModule, NgIf, NgForOf, MatDialogContent, MatFormFieldModule, 
    MatInputModule, MatSelectModule, MatSnackBarModule,MatDialogActions,MatButton,MatToolbar,MatToolbarRow],
  template: `
    <div id="dialog-title">
    <h2 mat-dialog-title>Add New Song</h2>
    </div>
    <form [formGroup]="newSongForm" (ngSubmit)="addNewSong()">
    <mat-dialog-content>
      <mat-form-field appearance="fill">
        <mat-label>Title</mat-label>
        <input matInput formControlName="title" id="title" required>
      </mat-form-field>
      <mat-form-field appearance="fill">
        <mat-label>Category</mat-label>
        <mat-select formControlName="category" id="category" required>
          <mat-option *ngFor="let category of categories" [value]="category">{{category}}</mat-option>
        </mat-select>
      </mat-form-field>
      <mat-form-field appearance="fill">
        <mat-label>Composer</mat-label>
        <input matInput formControlName="composer" id="composer" required>
      </mat-form-field>
      <mat-toolbar id="file-upload-toolbar">
      <mat-toolbar-row id="file-upload">
        <input type="file" class="file-input" formControlName="midiFile" (change)="onFileSelected($event)" #fileUpload />
        <div class="file-upload"> {{fileName || "No file uploaded yet."}} </div>
        <button
          mat-button
          type="button"
          color="primary"
          class="upload-button"
          (click)="fileUpload.click()"
        >
          Choose File
        </button>
      </mat-toolbar-row>
      <mat-toolbar-row>
        <div *ngIf="formError || fileError" class="error-box">{{ formError || fileError }}</div>
      </mat-toolbar-row>
      </mat-toolbar>
    </mat-dialog-content>
    <mat-dialog-actions>
      <button mat-button type="button" (click)="onCancel()">Cancel</button>
      <button mat-button color="primary" type="submit">Save</button>
    </mat-dialog-actions>
    </form>
  `,
  styleUrls: ['./add-song-dialog.component.css']
})
export class AddSongDialogComponent {
  newSongForm = new FormGroup(
    {
      title: new FormControl(''),
      composer: new FormControl(''),
      category: new FormControl(''),
      midiFile: new FormControl(''),
    }
  )

  categories: string[] = [];
  fileName = '';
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
    this.refreshCategories();
  }

  refreshCategories(){
    this.categoryService.getCategories().subscribe(data => {
      this.categories = data;
    });
  }
  addNewSong(): void{
    if (this.newSongForm.valid && this.selectedFile) {
      this.formError = null; // Clear any previous error
      const formData = new FormData();
      formData.append('title', this.newSongForm.value.title ?? '');
      formData.append('composer', this.newSongForm.value.composer ?? '');
      formData.append('category', this.newSongForm.value.category ?? '');
      formData.append('midiPath', this.fileName);
      formData.append('midiFile', this.selectedFile);
      this.songsService.addSong(formData).subscribe(() => {
        this.snackBar.open('Song added successfully!', 'Close', {
          duration: 3000,
        });
        this.songAdded.emit();
        this.dialogRef.close();
        this.fileName = ''; //reset the file name after the song is added
      }, error => {
        this.formError = "Error adding song: " + error;
      });
      //console.table(Object.fromEntries(this.formData));
    } else {
      this.formError = "Please fill out all fields and upload a MIDI file.";
    }
  }

  onCancel(): void {
    this.dialogRef.close();
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file: File = input.files[0];
      const fileExtension = file.name.split('.').pop()?.toLowerCase();
      if (fileExtension === 'mid' || fileExtension === 'midi') {
        this.fileName = file.name;
        this.selectedFile = file;
        this.fileError = null; // Clear any previous error
      } else {
        this.selectedFile = null;
        this.fileName = '';
        this.fileError = 'Invalid file type. Only .mid and .midi files are allowed.';
        input.value = '';
      }
    }
  }
}
