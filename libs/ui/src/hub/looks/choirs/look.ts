import '../../../choirs/paper.css';
import { homeScene } from '../../../choirs/home';
import { sceneLook } from '../scene/look';

/** The open chats as a choir, the user on the other side, and a seam between them. */
export const choirs = sceneLook({
  id: 'choirs',
  title: 'Two choirs',
  about: 'Your chats sing, and you answer',
  picture:
    '<path d="M-99 0H72l8 64H-99z" fill="#151619"/><path d="M72 0h150v64H80z" fill="#f3ecdc"/><circle cx="104" cy="20" r="10" fill="#fdfaf1"/><path d="M-99 50H78l2 14H-99z" fill="#28292c"/><path d="m12 50 9-22h6l9 22z" fill="#ff7fa8"/><circle cx="24" cy="22" r="8" fill="#ffe9cf"/><path d="M42 50V34a9 9 0 0 1 18 0v16z" fill="#b8a0f7"/><circle cx="51" cy="20" r="8" fill="#6fe0bd"/><path d="m92 58 6-20h6l6 20z" fill="#1c1d20"/><circle cx="101" cy="33" r="7" fill="#ffe9cf"/>',
  kind: 'singers choirs',
  scene: 'choirs',
  draw: homeScene,
});
