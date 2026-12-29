# itsrj.in

Portfolio of Rishabh Jain, Applied AI Project Manager.

A static site: plain HTML on the RJ design system (`assets/rj/`, shared with Tailor and copied in, never
edited here), plus the little that only this site needs (`assets/css/site.css`, `assets/js/site.js`). There are no third-party requests at runtime.
The pages were generated from a build script that is not part of this repository, so edit the
HTML directly or regenerate it. The deploy workflow publishes the whole repository as-is, so
anything committed here is publicly fetchable.

- `/work/` and `/work/<case>/`: case studies (commission case platform, tax council platform, clean-energy certification, wind portfolio, national registry). Client and programme names are kept generic on purpose; run `node tools/scan-confidential.mjs` before committing
- `/experience/`, `/ai/`, `/notes/`, `/about/`, `/resume/` (`/method/` and `/now/` redirect)
- `assets/share/`: share cards and one-page PDFs
- `files/`: résumé downloads
- `resume.json`: the résumé in JSON Resume format, and the single source for `/resume/` and the PDF.
  Edit it, then run `node tools/build-resume.mjs` (it refuses confidential terms and phone numbers)
- `llms.txt`: a plain summary of the site for AI assistants and agents; keep it in step with the pages
- `llms-full.txt`: the full text of the key pages in one file for AI assistants. Generated: after changing page content run `node tools/build-llms-full.mjs`, then the confidentiality scan.
- Every public page carries schema.org structured data (Person, ProfilePage, Article and so on)
- `/design/`: the design system's own website and download. Generated, never edited here; see `DESIGN.md`
- `tailor/`: résumé tailoring tool, rule-based with an optional AI rewrite, noindex and unlinked; see `tailor/README.md`
- `tailor/backend/`: the private backend and dashboard that hold the NVIDIA key for that rewrite. It runs on Cloudflare and is left out of the published site; see its README

## Blog

The posts are written in Pages CMS and live in a separate private repository, `blog`. Its workflow checks each post and starts "Deploy site" here, which runs `tools/build-blog.mjs` to make `/blog/`, the topic pages, the feed, and the entries in the menu, on the home page (between the `blog` comments in `index.html`), in `sitemap.xml` and `llms.txt`. None of that is committed: this repository is public, so drafts and old versions of posts must not be in it.

- A post that names a client or programme, or holds a phone number, is held back. The reason is printed only in the private repository.
- `BLOG_TOKEN` is an Actions secret in both repositories: a fine-grained token for these two repositories only, with Contents read and Actions read and write. Without it the blog page has no posts; when it has expired the deploy stops and the live site stays as it is.
- The blog page and its place on the home page are always there. While there are fewer than three posts, lessons from `/notes/` fill the space.
- To try it here: `node tools/build-blog.mjs <posts folder> --out <copy of the site>`. `--check` writes nothing and says what is wrong.
- `tools/vendor/` holds fixed copies of marked 18.4.2 and js-yaml 5.6.0 (both MIT), so publishing downloads no code.

## Design and share assets

- `DESIGN.md`: how this site uses the design system. Read it before changing any style.
- `tools/check-site.mjs`: checks headings, tables, links, downloads, tabs and spacing on every page. Run it before committing. The tools are run on Node 22.
- `tools/check-menu.mjs`: opens the phone menu on every page, in both themes, and checks that each link can be read and tapped. Run it after changing the header or colours (needs Playwright).
- `tools/build-share.mjs`: rebuilds the link-preview images and one-page PDFs in `assets/share/` from the case pages (needs Playwright locally).
