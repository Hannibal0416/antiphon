import '../../../road/road.css';
import { roadScene } from '../../../road/home';
import { sceneLook } from '../scene/look';

/** The open chats as singers on a road, drawn with one pen. The user walks from one to the other. */
export const walk = sceneLook({
  id: 'walk',
  title: 'Choir walk',
  about: 'Your chats sing at a road, and you walk to them',
  picture:
    '<path d="M-99-9h330v80H-99z" fill="#f8f4f1"/><g fill="none" stroke="#3e22ac"><circle cx="84" cy="15" r="8"/><path d="M-99 40c30-14 60-16 90-6s60 2 90-4 80 6 150-6M8 34l5-9m6 9 4-8m52 9 5-9m6 8 4-8"/><path d="M-99 52q99-6 160-1t170-3M-99 63q99-6 160-1t170-3" stroke-width="2"/><path d="M38 40V24h14v16M36 24l9-9 9 9z" fill="#f8f4f1"/></g><path d="m56 49 8-20h5l8 20z" fill="#f8f4f1" stroke="#3e22ac"/><circle cx="66.500" cy="22" r="7" fill="#f8f4f1" stroke="#3e22ac"/><path d="M101 56V40a7 7 0 0 1 14 0v16z" fill="#f8f4f1" stroke="#3e22ac"/><circle cx="108" cy="28" r="7" fill="#f8f4f1" stroke="#3e22ac"/><path d="m12 60 5-17h5l5 17z" fill="#3e22ac"/><circle cx="19.500" cy="37" r="6" fill="#f8f4f1" stroke="#3e22ac"/>',
  kind: 'singers road',
  scene: 'walk',
  draw: (chats, _, open) => roadScene(chats, open, 'walk'),
});
