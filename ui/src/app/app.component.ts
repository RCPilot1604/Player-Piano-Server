import { afterNextRender, Component, signal, ViewChild } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { serverUrl } from './server-url';
import { SongListComponent } from './song-list/song-list.component';
import { MatToolbarRow } from '@angular/material/toolbar';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatMenuModule } from '@angular/material/menu';
import { AddSongDialogComponent } from './add-song-dialog/add-song-dialog.component';
import { MatDialog } from '@angular/material/dialog';
import { AddCategoryDialogComponent } from './add-category-dialog/add-category-dialog/add-category-dialog.component';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, SongListComponent, MatToolbarRow, MatIconModule, MatButtonModule, MatMenuModule],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css'
})
export class AppComponent {
  title = 'ui';
  readonly calibrationUrl = signal<string | null>(null);
  @ViewChild(SongListComponent) private songList?: SongListComponent;

  constructor(private dialog: MatDialog) {
    afterNextRender(() => this.calibrationUrl.set(serverUrl('http') + '/calibration'));
  }

  openAddSongDialog(): void {
    const dialogRef = this.dialog.open(AddSongDialogComponent);
    dialogRef.componentInstance.songAdded.subscribe(() => this.songList?.refreshSongs());
  }

  openAddCategoryDialog(): void {
    const dialogRef = this.dialog.open(AddCategoryDialogComponent);
    dialogRef.afterClosed().subscribe(added => {
      if (added) this.songList?.refreshCategories();
    });
  }
}
