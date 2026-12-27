import '../../../choirs/paper.css';
import './look.css';
import type { HomeChat } from '@antiphon/shared/hub/messages';
import { homeScene, MOST, onStage } from '../../../choirs/home';
import { make } from '../../../elements';
import { nothingMoves } from '../../../motion';
import { watchRoom } from '../../../room';
import { call } from '../../rpc';
import { keepFocus } from '../../split';
import type { Look, Shown } from '../look';
import { type Choir, scenes } from '../map3d/look';

const isDark = () => document.body.matches('.vscode-dark, .vscode-high-contrast:not(.vscode-high-contrast-light)');

/** What the 3D scene needs to know of the battery. */
type Battery = EventTarget & { charging: boolean };

/** The 3D scene, and what it shows. It is there without `now` while its library loads. */
interface InScene {
  now?: Shown<Choir>;
  drawn: string;
}

/** The open chats as a choir, the user on the other side, and a seam between them. */
export const choirs: Look = {
  id: 'choirs',
  title: 'Two choirs',
  about: 'Your chats sing, and you answer',
  hasChats: true,
  picture:
    '<path d="M-99 0H72l8 64H-99z" fill="#151619"/><path d="M72 0h150v64H80z" fill="#f3ecdc"/><circle cx="104" cy="20" r="10" fill="#fdfaf1"/><path d="M-99 50H78l2 14H-99z" fill="#28292c"/><path d="m12 50 9-22h6l9 22z" fill="#ff7fa8"/><circle cx="24" cy="22" r="8" fill="#ffe9cf"/><path d="M42 50V34a9 9 0 0 1 18 0v16z" fill="#b8a0f7"/><circle cx="51" cy="20" r="8" fill="#6fe0bd"/><path d="m92 58 6-20h6l6 20z" fill="#1c1d20"/><circle cx="101" cy="33" r="7" fill="#ffe9cf"/>',
  show(host, first) {
    const el = make('div', 'choirs');
    const drawing = make('div', '');
    el.append(drawing);
    host.append(el);
    let chats = first.chats;
    let shown: HomeChat[] = [];
    let drawn = '';
    let closed = false;
    let scene: InScene | undefined;
    /** Not known yet, or this browser doesn't say. */
    let battery: Battery | undefined;
    let isPowerKnown = false;
    const open = (i: number) => void call('chats.show', { id: shown[i].id });

    /** The 3D scene takes power, so it is only there while the Mac has it from the wall, unless the user chose otherwise. */
    const wants3d = () => {
      const chosen = document.documentElement.dataset.scene;
      return shown.length > 0 && chosen !== 'still' && !nothingMoves() && (chosen === '3d' || (battery?.charging ?? true));
    };
    const end3d = () => {
      scene?.now?.close();
      scene = undefined;
    };
    const show3d = (choir: Choir) => {
      if (!wants3d()) return end3d();
      // Nobody sees it, such as while a chat is in front. It is drawn when there is room again.
      if (!el.clientWidth) return;
      const { colors, style } = document.documentElement.dataset;
      const what = JSON.stringify([choir, colors, style]);
      if (scene) {
        if (scene.drawn !== what) scene.now?.update(choir);
        scene.drawn = what;
        return;
      }
      const mine: InScene = { drawn: what };
      scene = mine;
      void scenes()
        .then((s) => {
          if (scene !== mine) return;
          const now = choirNow();
          mine.now = s.choirs(el, now, open);
          // It may have changed while the library loaded.
          update();
        })
        // Without 3D, the drawing stays: it shows the same.
        .catch(() => {});
    };
    const choirNow = (): Choir => ({
      chats: shown.map(({ title, state, singer }) => ({ title: title || 'New chat', state, who: singer })),
      isDark: isDark(),
    });
    const update = () => {
      if (closed) return;
      shown = onStage(chats, MOST);
      const choir = choirNow();
      const what = JSON.stringify([choir, shown.map((c) => c.id), chats.length]);
      if (what !== drawn) {
        drawn = what;
        const left = chats.length - shown.length;
        keepFocus(drawing, () => {
          const picture = homeScene(choir.chats, choir.isDark, open);
          picture.querySelectorAll<SVGElement>('.c-singer').forEach((e, i) => (e.dataset.key = String(shown[i].id)));
          drawing.replaceChildren(
            picture,
            ...(left ? [make('p', 'more', `and ${left} more`)] : []),
            ...(shown.length ? [] : [make('p', 'nobody', 'Nobody sings yet. Your chats stand here once you say something in one.')]),
          );
        });
      }
      if (isPowerKnown) show3d(choir);
    };
    update();

    // Other colors or another setting, and Home comes to the front.
    const looks = new MutationObserver(update);
    looks.observe(document.body, { attributeFilter: ['class'] });
    looks.observe(document.documentElement, { attributeFilter: ['data-colors', 'data-style', 'data-scene', 'data-calm'] });
    let leave: (() => void) | undefined;
    void ((navigator as { getBattery?(): Promise<Battery> }).getBattery?.() ?? Promise.resolve(undefined))
      .catch(() => undefined)
      .then((found) => {
        if (closed) return;
        battery = found;
        isPowerKnown = true;
        battery?.addEventListener('chargingchange', update);
        update();
        leave = watchRoom(el, update);
      });
    return {
      update(now) {
        chats = now.chats;
        update();
      },
      close() {
        closed = true;
        looks.disconnect();
        leave?.();
        battery?.removeEventListener('chargingchange', update);
        end3d();
        el.remove();
      },
    };
  },
};
