import type { Answers, Question } from '@antiphon/shared/agents/common/asks';
import type { Field, FormParams } from './protocol';

interface Choice {
  value: string;
  label: string;
}

const choices = (values?: string[], titled?: { const: string; title?: string }[]): Choice[] =>
  titled?.map((o) => ({ value: o.const, label: o.title ?? o.const })) ?? values?.map((v) => ({ value: v, label: v })) ?? [];

function choicesOf(f: Field): Choice[] {
  if (f.type === 'boolean')
    return [
      { value: 'true', label: 'Yes' },
      { value: 'false', label: 'No' },
    ];
  return f.type === 'array' ? choices(f.items?.enum, f.items?.anyOf) : choices(f.enum, f.oneOf);
}

/** A field for an answer in the user's own words, next to the one with the choices. We always allow such answers, so it isn't asked for. */
const OWN_WORDS = /_(?:other|note)$/;
const NONE = 'None of the above';

/** A form the agent wants filled in, as questions to the user, and their answers as its content. */
export function formQuestions({ message, requestedSchema }: FormParams): { questions: Question[]; content(answers: Answers): Record<string, unknown> } {
  const all = requestedSchema?.properties ?? {};
  const isCompanion = (key: string) => OWN_WORDS.test(key) && Object.hasOwn(all, key.replace(OWN_WORDS, ''));
  const fields = Object.entries(all).filter(([key]) => !isCompanion(key));
  const companion = (key: string) => Object.keys(all).find((k) => isCompanion(k) && k.replace(OWN_WORDS, '') === key);
  const asked = fields.map(([key, f], i): Question => {
    const name = f.title || key;
    // Answers are kept by question, so no two may be the same.
    const own = fields.length === 1 ? (companion(key) && f.title) || message : `${name}${f.description ? `: ${f.description}` : ''}${/[?.]$/.test(f.description ?? name) ? '' : '?'}`;
    return {
      question: fields.length > 1 && i === 0 && !companion(key) ? `${message}\n\n${own}` : own,
      header: companion(key) ? '' : name,
      options: choicesOf(f)
        .filter((c) => !companion(key) || c.label !== NONE)
        .map((c) => ({ label: c.label, description: '' })),
      multiSelect: f.type === 'array',
    };
  });
  return {
    questions: asked,
    content: (answers) =>
      Object.fromEntries(
        fields.flatMap(([key, f], i): [string, unknown][] => {
          const answer = answers[asked[i].question];
          if (answer === undefined) return [];
          const words = companion(key);
          const known = choicesOf(f);
          if (!words || known.some((c) => c.label === answer) || f.type === 'array') return [[key, valueOf(f, answer)]];
          const none = known.find((c) => c.label === NONE);
          return none
            ? [
                [key, none.value],
                [words, answer],
              ]
            : [[words, answer]];
        }),
      ),
  };
}

/** Answers in the user's own words are passed on as they are. */
function valueOf(f: Field, answer: string): unknown {
  const all = choicesOf(f);
  const value = (label: string) => all.find((c) => c.label === label)?.value ?? label;
  if (f.type === 'array') return all.some((c) => c.label === answer) ? [value(answer)] : answer.split(', ').map(value);
  if (f.type === 'boolean') return answer === 'Yes' ? true : answer === 'No' ? false : answer;
  if ((f.type === 'number' || f.type === 'integer') && answer.trim() && Number.isFinite(Number(answer))) return Number(answer);
  return value(answer);
}
