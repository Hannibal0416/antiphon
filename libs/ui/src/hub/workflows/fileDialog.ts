import { button, make } from '../../elements';
import { MOST_PREVIEW, preview } from '../../preview';

export interface FileDialogHost {
  /** Where the run works. */
  folder: string;
  /** Opens a file in the editor, such as `src/a.ts:12`. */
  open(path: string): void;
  browse(url: string): Promise<unknown>;
  /** The page says it, as it couldn't be seen behind the dialog. */
  failed(err: unknown): void;
}

/** Shows a Markdown file in front of the page. It is in `root` and not in the details of a run, because those are drawn again while it is read. */
export function showFile(root: HTMLElement, file: string, text: string, host: FileDialogHost): void {
  closeFile();
  const dialog = make('dialog', 'fileDialog');
  const title = make('h2', '', file);
  title.id = 'fileDialogTitle';
  dialog.setAttribute('aria-labelledby', title.id);
  const leave = (path: string) => {
    dialog.close();
    host.open(path);
  };
  const actions = make('div', 'actions');
  actions.append(
    button('Open file', 'secondary', () => leave(file)),
    button('Close', '', () => dialog.close()),
  );
  const head = make('div', 'fileDialogHead');
  head.append(title, actions);
  const page = make('div', 'filePage');
  page.tabIndex = 0;
  if (text.length > MOST_PREVIEW) page.append(make('pre', '', text));
  else
    page.append(
      preview(file, text, {
        folder: host.folder,
        show: (to, part, line) => {
          if (to !== file) return leave(line ? `${to}:${line}` : to);
          const all = [...page.querySelectorAll<HTMLElement>('[data-part]')];
          const heading = part && (all.find((h) => h.dataset.part === part) ?? all.find((h) => h.dataset.part === part.toLowerCase()));
          if (heading) heading.scrollIntoView({ block: 'start' });
        },
        browse: (url) =>
          void host.browse(url).catch((err: unknown) => {
            dialog.close();
            host.failed(err);
          }),
      }),
    );
  // This page can't load them.
  for (const img of page.querySelectorAll<HTMLImageElement>('img[data-picture]')) {
    const { picture } = img.dataset;
    const name = img.alt || 'Picture';
    // A link around it leads somewhere else, and there can be only one.
    img.replaceWith(img.closest('a') ? make('span', '', name) : button(name, 'link', () => leave(picture!)));
  }
  dialog.append(head, page);
  dialog.addEventListener('close', () => dialog.remove());
  root.append(dialog);
  dialog.showModal();
  page.focus();
}

/** When the user goes to another page, where it would be in the way without being seen. */
export const closeFile = (): void => document.querySelector<HTMLDialogElement>('.fileDialog')?.close();
