# Ui

This project was generated using [Angular CLI](https://github.com/angular/angular-cli) version 19.0.5.

## Development server

To start a local development server, run:

```bash
ng serve
```

Once the server is running, open your browser and navigate to `http://localhost:4200/`. The application will automatically reload whenever you modify any of the source files.

## Test free play locally

Use a Node.js version supported by the Angular CLI. CI uses Node.js 22.23.5. From the repository root, install the server and UI dependencies with `npm --prefix server ci` and `npm --prefix ui ci`. Start the simulated piano and backend:

```bash
npm --prefix server run dev:free-play
```

In a second terminal, start the Angular preview:

```bash
npm --prefix ui run start:free-play
```

Open [the local preview](http://127.0.0.1:4201/). With the player idle and the volume above zero, press and hold a white or black key below the falling-note area. The key highlights and the simulator prints note-on and note-off events. The simulator uses temporary library data and produces no sound. Stop both commands with Ctrl+C when finished.

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
ng build
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Running unit tests

To execute unit tests with the [Karma](https://karma-runner.github.io) test runner, use the following command:

```bash
ng test
```

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.
