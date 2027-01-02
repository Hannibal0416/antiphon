import { loadSignedIn } from './otherAgents';
import { attempt, goTo, type Page } from './page';
import { closeFile } from './workflows/fileDialog';
import { Runs } from './workflows/runs';

export const runs = new Runs();

/** What workflows work on, and what they did. */
export const runsPage: Page = {
  id: 'runs',
  title: 'Runs',
  about: 'Each request that a workflow works on, now or earlier.',
  open(root) {
    runs.split.mount(root);
    root.addEventListener('pointerdown', () => (pressed = true));
    for (const over of ['pointerup', 'pointercancel']) {
      window.addEventListener(over, () => {
        pressed = false;
        // The click itself comes right after this.
        if (waits) setTimeout(() => runs.draw());
        waits = false;
      });
    }
    void load();
    // The models that a run can be resumed with are only listed for agents that are signed in.
    void loadSignedIn().then(
      () => runs.draw(),
      () => {},
    );
  },
  shown: () => runs.draw(),
  left() {
    runs.picture.close();
    closeFile();
  },
  select(id) {
    closeFile();
    // A filter could hide it.
    runs.only('');
    runs.split.open(id);
    runs.draw();
  },
  changed(topic) {
    if (topic === 'runs') void load();
  },
};

/** A run that works is drawn again every second. In the middle of a click that would lose it, so it waits for the mouse button. */
let pressed = false;
let waits = false;

async function load(): Promise<void> {
  await attempt('Could not load the runs', () => runs.load());
  if (pressed) waits = true;
  else runs.draw();
}

/** Those of one workflow, or all. */
export function showRuns(workflow: string): void {
  runs.only(workflow);
  goTo('runs');
}
