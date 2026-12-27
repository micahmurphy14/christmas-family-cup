import crypto from "node:crypto";

export const TRIVIA_BUFFER_MS = 15000;

function defaultRandomInt(max) {
  return crypto.randomInt(max);
}

export function shuffleInPlace(list, randomInt = defaultRandomInt) {
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

export function placeCorrectChoice(question, targetIndex, randomInt = defaultRandomInt) {
  const correct = question.choices[question.correctIndex];
  const others = question.choices.filter((_, index) => index !== question.correctIndex);
  shuffleInPlace(others, randomInt);
  const choices = [];
  let otherIndex = 0;
  for (let index = 0; index < question.choices.length; index += 1) {
    choices.push(index === targetIndex ? correct : others[otherIndex++]);
  }
  return {
    ...question,
    choices,
    correctIndex: targetIndex,
  };
}

export function prepareTriviaDeck(questions, randomInt = defaultRandomInt) {
  const targets = questions.map((_, index) => index % 4);
  shuffleInPlace(targets, randomInt);
  if (questions.length >= 4) {
    const present = new Set(targets);
    for (let slot = 0; slot < 4; slot += 1) {
      if (!present.has(slot)) targets[slot] = slot;
    }
  }
  return questions.map((question, index) => placeCorrectChoice(question, targets[index] ?? 0, randomInt));
}
