import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';

import { AddSongDialogComponent } from './add-song-dialog.component';

describe('AddSongDialogComponent', () => {
  let component: AddSongDialogComponent;
  let fixture: ComponentFixture<AddSongDialogComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AddSongDialogComponent],
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        provideNoopAnimations(),
        { provide: MatDialogRef, useValue: { close: () => {} } },
        { provide: MatSnackBar, useValue: { open: () => {} } },
      ],
    })
    .compileComponents();

    fixture = TestBed.createComponent(AddSongDialogComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne(req => req.url.endsWith('/api/categories')).flush(['Test']);
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
