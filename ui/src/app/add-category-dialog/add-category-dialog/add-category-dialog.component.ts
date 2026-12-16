import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { NgIf } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { CategoryService } from '../../categories.service';

@Component({
  selector: 'app-add-category-dialog',
  imports: [NgIf, ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.Default,
  template: `
    <div class="library-dialog">
      <h2 id="add-category-heading">Add category</h2>
      <form [formGroup]="newCategoryForm" (ngSubmit)="addNewCategory()">
        <label for="newCategory">Category name</label>
        <input type="text" id="newCategory" formControlName="category" required>
        <p *ngIf="error" class="error" role="alert">{{ error }}</p>
        <div class="dialog-actions">
          <button type="button" (click)="onCancel()">Cancel</button>
          <button class="primary" type="submit" [disabled]="!newCategoryForm.valid">Save</button>
        </div>
      </form>
    </div>
  `,
})
export class AddCategoryDialogComponent {
  private readonly categoryService = inject(CategoryService);
  private readonly dialogRef = inject(MatDialogRef<AddCategoryDialogComponent>);
  private readonly snackBar = inject(MatSnackBar);

  readonly newCategoryForm = new FormGroup({
    category: new FormControl('', { nonNullable: true }),
  });
  error: string | null = null;

  addNewCategory(): void {
    if (!this.newCategoryForm.valid) return;
    this.error = null;
    this.categoryService.addCategory(this.newCategoryForm.getRawValue().category).subscribe({
      next: () => {
        this.dialogRef.close(true);
        this.snackBar.open('Category added successfully', 'Close', { duration: 3000 });
      },
      error: response => {
        this.error = response.error?.message ?? 'Unable to add the category.';
      },
    });
  }

  onCancel(): void {
    this.dialogRef.close();
  }
}
