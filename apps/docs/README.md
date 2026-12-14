# AuthHero Documentation

This is the VitePress-powered documentation site for AuthHero.

## Development

To start the development server:

```bash
npm run dev
```

To build the static site:

```bash
npm run build
```

To preview the built site:

```bash
npm run preview
```

## Structure

- `/index.md` - Homepage
- `/getting-started.md` - Getting started guide
- `/architecture.md` - Architecture overview
- `/concepts.md` - Core concepts
- `/session-management.md` - Session and login session architecture
- `/api/` - API documentation
- `/apps/` - Application documentation
- `/packages/` - Package documentation
- `/guides/` - User guides
- `/contributing/` - Contributing guidelines
- `/auth0-comparison/` - Auth0 comparison docs

## The AuthHero Book

`/book/` is a short book that explains authentication and AuthHero from start to finish. It is promoted on the homepage and is also published as a PDF and an EPUB.

- `book/chapters.json` is the one list of chapters, grouped into parts. The sidebar, the contents on `/book/`, the PDF and the EPUB all read it, so adding or reordering a chapter is a change there plus the chapter's markdown file.
- Each chapter is an ordinary page: `book/NN-slug.md`. Keep the "Chapter N · Part" line above the title in step with `chapters.json`.
- The downloads are `public/authhero-book.pdf` and `public/authhero-book.epub`. They are **committed**, so deploying the docs needs no browser.
- Give every diagram in a chapter an `accDescr:` line. The EPUB shows diagrams as images, and that line becomes the image's alternative text.

After editing a chapter, rebuild both files and commit them:

```bash
pnpm --filter @authhero/docs book:build
```

This builds the site and opens every chapter in headless Chromium. The PDF is the chapters printed as one document with a cover and contents (`scripts/build-book.mjs`); the EPUB is the same chapters repacked for e-readers (`scripts/book-epub.mjs`). If Chromium is missing, install it once with `pnpm --filter @authhero/docs exec playwright-core install chromium`.

## Configuration

The VitePress configuration is in `.vitepress/config.ts`.
