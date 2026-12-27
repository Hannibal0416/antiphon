import '../../../road/road.css';
import { roadScene } from '../../../road/home';
import { sceneLook } from '../scene/look';

/** The open chats as houses at a road, in one ink. How a house is drawn says what its chat does. */
export const ink = sceneLook({
  id: 'ink',
  title: 'Ink walk',
  about: 'Your chats are houses at a road, all in one ink',
  picture:
    '<path d="M-99-9h330v80H-99z" fill="#f8f4f1"/><g fill="none" stroke="#3e22ac"><circle cx="78" cy="15" r="8"/><path d="M-99 40c30-14 60-16 90-6s60 2 90-4 80 6 150-6M70 34l5-9m6 9 4-8m-1 9 5-9"/><path d="M-99 54q99-6 160-1t170-3M-99 64q99-6 160-1t170-3" stroke-width="2"/><path d="M92 53V29h18v24M88 31l13-12 13 12z" fill="#f8f4f1"/><path d="m93 38 6-8m-6 14 12-14m-12 20 17-20m-14 22 14-16m-8 17 8-10"/></g><path d="M12 54V30h20v24M7 32l15-13 15 13z" fill="#3e22ac"/><path d="M18 54V42h8v12" fill="#f8f4f1"/><path d="M22 19V9" stroke="#3e22ac" stroke-width="2"/><circle cx="22" cy="5" r="5.500" fill="#3e22ac"/><path d="M22 2v3.500m0 2v.1" stroke="#f8f4f1" stroke-width="1.500" stroke-linecap="round"/><path d="m56 58 4-13h6l4 13z" fill="#3e22ac"/><circle cx="63" cy="41" r="5" fill="#f8f4f1" stroke="#3e22ac"/>',
  kind: 'singers road inky',
  scene: 'ink',
  nobody: 'Nothing is at the road yet. Your chats stand here once you say something in one.',
  draw: (chats, _, open) => roadScene(chats, open, 'ink'),
});
