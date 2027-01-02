import { SharedMemory } from '@antiphon/core/memory/shared';

// Another program that notes things at the same moment: node noter.cjs <folder of the memory> <who>
const [dir, who] = process.argv.slice(2);
const memory = new SharedMemory('/work/shop', dir);
for (let i = 0; i < 10; i++) memory.change('project', { add: [`${who}${i}`] });
