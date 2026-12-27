import test from "node:test";
import assert from "node:assert/strict";
import { TRIVIA } from "../../server/content.js";
import { prepareTriviaDeck } from "../../server/trivia.js";
import { createRoomStore } from "../../server/game.js";

test("trivia bank has 80 or more unique hard questions", () => {
  assert.ok(TRIVIA.length >= 100);
  const ids = new Set();
  const prompts = new Set();
  const categories = {
    "Nativity and Scripture": 0,
    "Christmas Carols": 0,
    "Christmas Movies": 0,
    "Christmas History": 0,
  };
  for (const question of TRIVIA) {
    assert.equal(ids.has(question.id), false, question.id);
    assert.equal(prompts.has(question.prompt), false, question.prompt);
    ids.add(question.id);
    prompts.add(question.prompt);
    assert.equal(question.choices.length, 4);
    assert.equal(new Set(question.choices).size, 4);
    assert.ok([0, 1, 2, 3].includes(question.correctIndex));
    assert.ok(question.choices[question.correctIndex]);
    const blob = [question.prompt, question.category, ...question.choices].join(" ");
    assert.equal(/[\u2013\u2014]/.test(blob), false, question.id);
    if (categories[question.category] !== undefined) categories[question.category] += 1;
  }
  assert.ok(categories["Nativity and Scripture"] >= 30);
  assert.ok(categories["Christmas Carols"] >= 20);
  assert.ok(categories["Christmas Movies"] >= 20);
  assert.ok(categories["Christmas History"] >= 15);
});

test("server shuffle keeps four choices and can place the answer on every letter", () => {
  const prepared = prepareTriviaDeck(TRIVIA.slice(0, 20), (max) => max - 1);
  const slots = new Set(prepared.map((question) => question.correctIndex));
  assert.equal(slots.size, 4);
  for (const question of prepared) {
    assert.equal(question.choices.length, 4);
    assert.equal(new Set(question.choices).size, 4);
  }
});

test("trivia stage deals 25 questions and New Game avoids recent repeats", () => {
  const store = createRoomStore();
  const room = store.createRoom();
  store.joinRoom(room.code, { name: "Micah" });
  assert.equal(room.triviaCount, 25);
  store.hostAction(room.code, room.hostToken, "startGame");
  const firstIds = room.trivia.questions.map((question) => question.id);
  assert.equal(firstIds.length, 25);
  assert.equal(new Set(firstIds).size, 25);
  store.hostAction(room.code, room.hostToken, "playAgain");
  store.hostAction(room.code, room.hostToken, "startGame");
  const secondIds = room.trivia.questions.map((question) => question.id);
  assert.equal(secondIds.length, 25);
  for (const id of secondIds) {
    assert.equal(firstIds.includes(id), false, id);
  }
});
