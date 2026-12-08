import { AfterViewInit, Component, inject, OnDestroy, ViewChild } from '@angular/core';
import { ApplicationRuntimeService } from './application-runtime.service';
import { CanvasFitControlComponent } from './canvas-fit-control.component';
import { CanvasFullscreenControlComponent } from './canvas-fullscreen-control.component';
import { NestingCanvasComponent } from './nesting-canvas.component';
import { NestingSidebarComponent } from './nesting-sidebar/nesting-sidebar.component';
import { SystemStatusComponent } from './system-status.component';

@Component({
  selector: 'cad-nesting-app',
  standalone: true,
  imports: [
    CanvasFitControlComponent,
    CanvasFullscreenControlComponent,
    NestingCanvasComponent,
    NestingSidebarComponent,
    SystemStatusComponent,
  ],
  template: `
    <div class="app">
      <aside class="sidebar">
        <header class="app-heading">
          <h1>Pattern Nesting</h1>
          <p>Import a DXF or XML file and optimize the nesting layout.</p>
        </header>

        <cad-nesting-sidebar id="sidebarPanels" class="sidebar-panels"></cad-nesting-sidebar>
      </aside>

      <main class="workspace">
        <section id="canvasContainer" class="canvas-container" aria-label="Nesting layout preview">
          <div class="canvas-topbar__heading">
            <span>NESTING LAYOUT</span>
            <cad-system-status></cad-system-status>
          </div>
          <div class="canvas-topbar__right">
            <div class="canvas-topbar__actions">
              <cad-canvas-fit-control></cad-canvas-fit-control>
              <cad-canvas-fullscreen-control id="fullscreenButtonHost"></cad-canvas-fullscreen-control>
            </div>
          </div>
          <cad-nesting-canvas
            id="nestingCanvas"
            class="nesting-canvas"
            (destroying)="disposeApplication()"
          ></cad-nesting-canvas>
        </section>

      </main>
    </div>
  `,
})
export class AppComponent implements AfterViewInit, OnDestroy {
  private readonly applicationRuntime = inject(ApplicationRuntimeService);

  @ViewChild(NestingCanvasComponent)
  private nestingCanvasComponent!: NestingCanvasComponent;

  @ViewChild(CanvasFullscreenControlComponent)
  private canvasFullscreenControl!: CanvasFullscreenControlComponent;

  ngAfterViewInit(): void {
    this.canvasFullscreenControl.setTargets(this.nestingCanvasComponent.hostElement);
    this.applicationRuntime.start(this.nestingCanvasComponent.ready);
  }

  ngOnDestroy(): void {
    this.applicationRuntime.dispose();
  }

  disposeApplication(): void {
    this.applicationRuntime.dispose();
  }
}
