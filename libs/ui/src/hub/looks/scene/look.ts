import './look.css';
import type { HomeChat } from '@antiphon/shared/hub/messages';
import { MOST, type OnStage, onStage } from '../../../choirs/home';
import { make } from '../../../elements';
import type { Road } from '../../../road/stops';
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

/** A look that shows the open chats as singers: as a drawing, and in 3D while there is power. */
export const sceneLook = (
  own: Pick<Look, 'id' | 'title' | 'about' | 'picture'> & {
    /** The class of the element with the colors. */
    kind: string;
    scene: 'choirs' | Road;
    /** What it says while there are no chats. */
    nobody?: string;
    draw(chats: OnStage[], isDark: boolean, open: (chat: number) => void): SVGElement;
  },
): Look => ({
  id: own.id,
  title: own.title,
  about: own.about,
  picture: own.picture,
  hasChats: true,
  show(host, first) {
    const el = make('div', own.kind);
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
      const { colors, pen, style } = document.documentElement.dataset;
      const what = JSON.stringify([choir, colors, pen, style]);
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
          mine.now = s[own.scene](el, now, open);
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
          const picture = own.draw(choir.chats, choir.isDark, open);
          picture.querySelectorAll<SVGElement>('.c-singer').forEach((e, i) => (e.dataset.key = String(shown[Number(e.dataset.chat ?? i)].id)));
          drawing.replaceChildren(
            picture,
            ...(left ? [make('p', 'more', `and ${left} more`)] : []),
            ...(shown.length ? [] : [make('p', 'nobody', own.nobody ?? 'Nobody sings yet. Your chats stand here once you say something in one.')]),
          );
        });
      }
      if (isPowerKnown) show3d(choir);
    };
    update();

    // Other colors or another setting, and Home comes to the front.
    const looks = new MutationObserver(update);
    looks.observe(document.body, { attributeFilter: ['class'] });
    looks.observe(document.documentElement, { attributeFilter: ['data-colors', 'data-pen', 'data-style', 'data-scene', 'data-calm'] });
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
});
