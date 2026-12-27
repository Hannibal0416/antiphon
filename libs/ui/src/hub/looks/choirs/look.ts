import '../../../choirs/paper.css';
import './look.css';
import type { HomeChat } from '@antiphon/shared/hub/messages';
import { costume, homeScene, MOST, onStage, type OnStage } from '../../../choirs/home';
import { make } from '../../../elements';
import { nothingMoves } from '../../../motion';
import type { Graph } from '../../home/graph';
import { call } from '../../rpc';
import { keepFocus } from '../../split';
import type { Look } from '../look';
import { scenes } from '../map3d/look';

const isDark = () => document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');

/** The 3D scene takes power, so it is only there while the Mac has it from the wall, unless the user chose otherwise. */
async function wants3d(): Promise<boolean> {
  const chosen = document.documentElement.dataset.scene;
  if (nothingMoves() || chosen === 'still') return false;
  if (chosen === '3d') return true;
  const battery = await (navigator as { getBattery?(): Promise<{ charging: boolean }> }).getBattery?.().catch(() => undefined);
  return battery?.charging ?? true;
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
    host.append(el);
    let drawn = '';
    let closed = false;
    let end3d: (() => void) | undefined;
    const open = (chats: HomeChat[]) => (i: number) => void call('chats.show', { id: chats[i].id });
    const update = ({ chats }: Graph) => {
      const shown = onStage(chats, MOST);
      const what = JSON.stringify([shown, isDark()]);
      if (what === drawn) return;
      drawn = what;
      const cast: OnStage[] = shown.map(({ id, title, state }) => ({ title: title || 'New chat', state, who: costume(window.location.host, id) }));
      end3d?.();
      end3d = undefined;
      keepFocus(el, () => {
        const scene = homeScene(cast, isDark(), open(shown));
        scene.querySelectorAll<SVGElement>('.c-singer').forEach((e, i) => (e.dataset.key = String(shown[i].id)));
        el.replaceChildren(scene, ...(shown.length ? [] : [make('p', 'nobody', 'Nobody sings yet. Your chats stand here once you say something in one.')]));
      });
      void wants3d()
        .then((yes) => (yes && !closed && drawn === what && shown.length ? scenes() : undefined))
        .then((s) => {
          if (!s || closed || drawn !== what) return;
          end3d = s.choirs(el, cast, { isDark: isDark(), open: open(shown) });
        })
        // Without 3D, the drawing stays: it shows the same.
        .catch(() => {});
    };
    update(first);
    // Other colors for the dark.
    const colors = new MutationObserver(() => update({ ...first, chats: last }));
    let last = first.chats;
    colors.observe(document.body, { attributeFilter: ['class'] });
    return {
      update(now) {
        last = now.chats;
        update(now);
      },
      close() {
        closed = true;
        colors.disconnect();
        end3d?.();
        el.remove();
      },
    };
  },
};
