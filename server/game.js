import crypto from "node:crypto";
import { CHARADES, FEUD_BOARDS, ROOM_CODES, TEAMS, TRIVIA } from "./content.js";
import { findFeudMatch } from "./match.js";
import { prepareTriviaDeck, shuffleInPlace, TRIVIA_BUFFER_MS } from "./trivia.js";

const MAX_PLAYERS = 32;
const MAX_NAME = 20;
const ROOM_TTL_MS = 12 * 60 * 60 * 1000;

function now() {
  return Date.now();
}

function id() {
  return crypto.randomUUID();
}

function token() {
  return crypto.randomBytes(18).toString("hex");
}

function cleanName(value) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME);
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function emptyStageScores() {
  return { 1: 0, 2: 0, 3: 0 };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createRoomStore() {
  const rooms = new Map();

  function touch(room) {
    room.updatedAt = now();
    room.version += 1;
  }

  function persistList() {
    return [...rooms.values()].map((room) => serializeRoom(room));
  }

  function serializeRoom(room) {
    const copy = clone(room);
    delete copy.clients;
    return copy;
  }

  function restoreRoom(raw) {
    if (!raw || !raw.code || !raw.hostToken) return null;
    const room = {
      ...raw,
      players: Array.isArray(raw.players) ? raw.players : [],
      clients: new Set(),
    };
    for (const player of room.players) {
      player.connected = false;
    }
    room.hostConnected = false;
    room.triviaCount = allowedTriviaCount(room.triviaCount);
    room.usedTriviaIds = Array.isArray(room.usedTriviaIds) ? room.usedTriviaIds : [];
    return room;
  }

  function load(list) {
    const cutoff = now() - ROOM_TTL_MS;
    for (const raw of list || []) {
      const room = restoreRoom(raw);
      if (!room) continue;
      if ((room.updatedAt || 0) < cutoff) continue;
      rooms.set(room.code, room);
    }
  }

  function pickCode() {
    const shuffled = [...ROOM_CODES].sort(() => Math.random() - 0.5);
    for (const code of shuffled) {
      if (!rooms.has(code)) return code;
    }
    for (let i = 0; i < 200; i += 1) {
      const code = Array.from({ length: 4 }, () =>
        "ABCDEFGHJKLMNPQRSTUVWXYZ".charAt(Math.floor(Math.random() * 24))
      ).join("");
      if (!rooms.has(code)) return code;
    }
    return null;
  }

  function createRoom() {
    if (rooms.size >= 200) {
      const error = new Error("Too many rooms are open right now");
      error.status = 503;
      throw error;
    }
    const code = pickCode();
    if (!code) {
      const error = new Error("No room codes available right now");
      error.status = 503;
      throw error;
    }
    const room = {
      code,
      hostToken: token(),
      createdAt: now(),
      updatedAt: now(),
      version: 1,
      mode: "team",
      teamCount: 2,
      stageSelect: "full",
      triviaSeconds: 20,
      triviaCount: 25,
      usedTriviaIds: [],
      charadesSeconds: 60,
      phase: "lobby",
      hostConnected: false,
      snow: true,
      players: [],
      customTrivia: [],
      customCharades: [],
      trivia: null,
      feud: null,
      charades: null,
      finale: null,
      lastEvent: null,
      paused: false,
      pauseStartedAt: null,
      clients: new Set(),
    };
    rooms.set(code, room);
    return room;
  }

  function getRoom(code) {
    return rooms.get(String(code || "").toUpperCase()) || null;
  }

  function requireRoom(code) {
    const room = getRoom(code);
    if (!room) {
      const error = new Error("Room not found");
      error.status = 404;
      throw error;
    }
    return room;
  }

  function requireHost(room, hostToken) {
    if (!hostToken || hostToken !== room.hostToken) {
      const error = new Error("Host controls are locked to the TV session");
      error.status = 403;
      throw error;
    }
  }

  function findPlayerByToken(room, playerToken) {
    return room.players.find((player) => player.token === playerToken) || null;
  }

  function requirePlayer(room, playerToken) {
    const player = findPlayerByToken(room, playerToken);
    if (!player) {
      const error = new Error("Player session not found");
      error.status = 401;
      throw error;
    }
    return player;
  }

  function activeTeams(room) {
    return TEAMS.slice(0, room.mode === "team" ? room.teamCount : 0);
  }

  function teamById(teamId) {
    return TEAMS.find((team) => team.id === teamId) || null;
  }

  function autoBalance(room) {
    const teams = activeTeams(room);
    if (!teams.length) return;
    room.players.forEach((player, index) => {
      player.teamId = teams[index % teams.length].id;
    });
  }

  function smallestTeam(room) {
    const teams = activeTeams(room);
    if (!teams.length) return null;
    const counts = Object.fromEntries(teams.map((team) => [team.id, 0]));
    for (const player of room.players) {
      if (player.teamId && counts[player.teamId] !== undefined) counts[player.teamId] += 1;
    }
    return teams.slice().sort((a, b) => counts[a.id] - counts[b.id] || a.name.localeCompare(b.name))[0].id;
  }

  function addScore(room, player, points, stage) {
    if (!points) return;
    player.score += points;
    player.stageScores[stage] = (player.stageScores[stage] || 0) + points;
    player.mvpScore = (player.mvpScore || 0) + points;
    if (room.mode === "team" && player.teamId) {
      const teamState = room.teamScores[player.teamId];
      if (teamState) {
        teamState.score += points;
        teamState.stageScores[stage] = (teamState.stageScores[stage] || 0) + points;
      }
    }
  }

  function addTeamScore(room, teamId, points, stage) {
    if (!points || !teamId) return;
    const teamState = room.teamScores[teamId];
    if (!teamState) return;
    teamState.score += points;
    teamState.stageScores[stage] = (teamState.stageScores[stage] || 0) + points;
  }

  function ensureTeamScores(room) {
    room.teamScores = room.teamScores || {};
    for (const team of TEAMS) {
      if (!room.teamScores[team.id]) {
        room.teamScores[team.id] = { score: 0, stageScores: emptyStageScores() };
      }
    }
  }

  function resetScores(room) {
    for (const player of room.players) {
      player.score = 0;
      player.mvpScore = 0;
      player.stageScores = emptyStageScores();
    }
    room.teamScores = {};
    ensureTeamScores(room);
  }

  function joinRoom(code, { name, token: existingToken, teamId }) {
    const room = requireRoom(code);
    ensureTeamScores(room);
    if (existingToken) {
      const existing = findPlayerByToken(room, existingToken);
      if (existing) {
        existing.connected = true;
        existing.lastSeen = now();
        if (name) {
          const cleaned = cleanName(name);
          if (cleaned) existing.name = cleaned;
        }
        touch(room);
        return { room, player: existing, rejoined: true };
      }
    }

    const cleaned = cleanName(name);
    if (!cleaned) {
      const error = new Error("Please enter a display name");
      error.status = 400;
      throw error;
    }

    const sameName = room.players.find(
      (player) => player.name.toLowerCase() === cleaned.toLowerCase()
    );
    if (sameName && !sameName.connected) {
      sameName.connected = true;
      sameName.lastSeen = now();
      touch(room);
      return { room, player: sameName, rejoined: true };
    }
    if (sameName && sameName.connected) {
      const error = new Error("That name is already in this room");
      error.status = 409;
      throw error;
    }
    if (room.players.length >= MAX_PLAYERS) {
      const error = new Error("This room is full");
      error.status = 409;
      throw error;
    }
    if (room.phase !== "lobby" && room.phase !== "finale") {
      const error = new Error("The tournament already started. Rejoin with the same phone if you were playing.");
      error.status = 409;
      throw error;
    }

    let assignedTeam = null;
    if (room.mode === "team") {
      const allowed = activeTeams(room).map((team) => team.id);
      assignedTeam = allowed.includes(teamId) ? teamId : smallestTeam(room);
    }

    const player = {
      id: id(),
      token: token(),
      name: cleaned,
      teamId: assignedTeam,
      connected: true,
      lastSeen: now(),
      score: 0,
      mvpScore: 0,
      stageScores: emptyStageScores(),
    };
    room.players.push(player);
    touch(room);
    return { room, player, rejoined: false };
  }

  function setPlayerTeam(room, player, teamId) {
    if (room.phase !== "lobby") {
      const error = new Error("Teams can only change in the lobby");
      error.status = 400;
      throw error;
    }
    if (room.mode !== "team") return;
    const allowed = activeTeams(room).map((team) => team.id);
    if (!allowed.includes(teamId)) {
      const error = new Error("Pick one of the Christmas teams");
      error.status = 400;
      throw error;
    }
    player.teamId = teamId;
    touch(room);
  }

  function triviaDeck(room) {
    const custom = (room.customTrivia || []).map((item, index) => ({
      id: item.id || `custom-t-${index}`,
      category: "Family Questions",
      prompt: item.prompt,
      choices: item.choices,
      correctIndex: item.correctIndex,
      custom: true,
    }));
    return [...TRIVIA, ...custom];
  }

  function charadesDeck(room) {
    const custom = (room.customCharades || []).map((item, index) => ({
      id: item.id || `custom-c-${index}`,
      difficulty: item.difficulty || "Medium",
      prompt: item.prompt,
      custom: true,
    }));
    return [...CHARADES, ...custom];
  }

  function allowedTriviaCount(value) {
    const count = Number(value);
    return count === 25 ? 25 : 25;
  }

  function selectTriviaQuestions(room) {
    const deck = triviaDeck(room);
    const wanted = Math.min(allowedTriviaCount(room.triviaCount), deck.length);
    const used = new Set(Array.isArray(room.usedTriviaIds) ? room.usedTriviaIds : []);
    const unused = shuffleInPlace(deck.filter((question) => !used.has(question.id)));
    const picked = unused.slice(0, wanted);
    if (picked.length < wanted) {
      const refill = shuffleInPlace(deck.filter((question) => !picked.some((item) => item.id === question.id)));
      picked.push(...refill.slice(0, wanted - picked.length));
      room.usedTriviaIds = picked.map((question) => question.id);
    } else {
      room.usedTriviaIds = [...used, ...picked.map((question) => question.id)];
    }
    return prepareTriviaDeck(picked);
  }

  function startTrivia(room) {
    const questions = selectTriviaQuestions(room);
    room.paused = false;
    room.pauseStartedAt = null;
    room.trivia = {
      questions,
      index: 0,
      answers: {},
      startedAt: now(),
      endsAt: now() + room.triviaSeconds * 1000,
      revealed: false,
      advanceAt: null,
      questionRemainingMs: null,
      advanceRemainingMs: null,
    };
    room.phase = "trivia_question";
    room.lastEvent = { type: "trivia_start", at: now() };
  }

  function beginTriviaQuestion(room) {
    room.trivia.answers = {};
    room.trivia.startedAt = now();
    room.trivia.endsAt = now() + room.triviaSeconds * 1000;
    room.trivia.revealed = false;
    room.trivia.advanceAt = null;
    room.trivia.questionRemainingMs = null;
    room.trivia.advanceRemainingMs = null;
    room.phase = "trivia_question";
  }

  function advanceTriviaQuestion(room) {
    if (!room.trivia) return;
    const nextIndex = room.trivia.index + 1;
    if (nextIndex >= room.trivia.questions.length) {
      if (room.stageSelect === "1") finishTournament(room);
      else startFeud(room);
    } else {
      room.trivia.index = nextIndex;
      beginTriviaQuestion(room);
    }
  }

  function currentQuestion(room) {
    if (!room.trivia) return null;
    return room.trivia.questions[room.trivia.index] || null;
  }

  function revealTrivia(room) {
    if (!room.trivia || room.phase !== "trivia_question") return;
    const question = currentQuestion(room);
    const duration = Math.max(1, room.triviaSeconds * 1000);
    for (const player of room.players) {
      const answer = room.trivia.answers[player.id];
      if (!answer || answer.choiceIndex !== question.correctIndex) continue;
      const elapsed = clamp(answer.at - room.trivia.startedAt, 0, duration);
      const remainingRatio = 1 - elapsed / duration;
      const points = 500 + Math.round(500 * remainingRatio);
      answer.points = points;
      answer.correct = true;
      addScore(room, player, points, 1);
    }
    room.trivia.revealed = true;
    room.trivia.advanceAt = now() + TRIVIA_BUFFER_MS;
    room.trivia.advanceRemainingMs = TRIVIA_BUFFER_MS;
    room.phase = "trivia_reveal";
    room.lastEvent = { type: "trivia_reveal", at: now() };
    touch(room);
  }

  function maybeAutoRevealTrivia(room) {
    if (room.paused || room.phase !== "trivia_question" || !room.trivia) return false;
    const everyoneAnswered =
      room.players.length > 0 &&
      room.players.every((player) => room.trivia.answers[player.id]);
    if (everyoneAnswered || now() >= room.trivia.endsAt) {
      revealTrivia(room);
      return true;
    }
    return false;
  }

  function startFeud(room) {
    room.feud = {
      boards: FEUD_BOARDS,
      index: 0,
      revealed: [],
      strikes: 0,
      bank: 0,
      controllingTeamId: null,
      stealTeamId: null,
      controllingPlayerId: null,
      guesses: [],
      lastGuess: null,
      awarded: false,
      winnerTeamId: null,
      winnerPlayerId: null,
    };
    beginFeudRound(room);
  }

  function beginFeudRound(room) {
    const feud = room.feud;
    feud.revealed = [];
    feud.strikes = 0;
    feud.bank = 0;
    feud.guesses = [];
    feud.lastGuess = null;
    feud.awarded = false;
    feud.winnerTeamId = null;
    feud.winnerPlayerId = null;
    if (room.mode === "team") {
      const teams = activeTeams(room);
      const control = teams[feud.index % teams.length];
      const steal = teams[(feud.index + 1) % teams.length];
      feud.controllingTeamId = control.id;
      feud.stealTeamId = steal.id;
      feud.controllingPlayerId = null;
    } else {
      const order = room.players.slice().sort((a, b) => a.name.localeCompare(b.name));
      const control = order[feud.index % Math.max(order.length, 1)];
      feud.controllingPlayerId = control ? control.id : null;
      feud.controllingTeamId = null;
      feud.stealTeamId = null;
    }
    room.phase = "feud_play";
    room.lastEvent = { type: "feud_round", at: now() };
  }

  function currentBoard(room) {
    return room.feud ? room.feud.boards[room.feud.index] : null;
  }

  function revealFeudAnswer(room, answerIndex, player) {
    const board = currentBoard(room);
    if (!board || answerIndex < 0 || answerIndex >= board.answers.length) return false;
    if (room.feud.revealed.includes(answerIndex)) return false;
    room.feud.revealed.push(answerIndex);
    const points = board.answers[answerIndex].points;
    room.feud.bank += points;
    if (player) {
      player.mvpScore = (player.mvpScore || 0) + points;
    }
    room.lastEvent = { type: "feud_flip", answerIndex, at: now() };
    if (room.feud.revealed.length === board.answers.length && room.phase === "feud_play") {
      finishFeudRound(room, {
        teamId: room.feud.controllingTeamId,
        playerId: room.feud.controllingPlayerId,
        stolen: false,
      });
    }
    return true;
  }

  function finishFeudRound(room, { teamId, playerId, stolen }) {
    if (!room.feud || room.feud.awarded) return;
    const points = room.feud.bank;
    if (room.mode === "team" && teamId) {
      addTeamScore(room, teamId, points, 2);
      const members = room.players.filter((player) => player.teamId === teamId);
      const share = members.length ? Math.round(points / members.length) : 0;
      for (const member of members) {
        member.score += share;
        member.stageScores[2] = (member.stageScores[2] || 0) + share;
      }
      room.feud.winnerTeamId = teamId;
    } else if (playerId) {
      const player = room.players.find((item) => item.id === playerId);
      if (player) addScore(room, player, points, 2);
      room.feud.winnerPlayerId = playerId;
    }
    room.feud.awarded = true;
    room.feud.stolen = Boolean(stolen);
    room.phase = "feud_round_end";
    room.lastEvent = { type: stolen ? "feud_steal_win" : "feud_round_win", at: now() };
  }

  function registerStrike(room) {
    room.feud.strikes += 1;
    room.lastEvent = { type: "feud_strike", strikes: room.feud.strikes, at: now() };
    if (room.feud.strikes >= 3) {
      if (room.mode === "team") {
        room.phase = "feud_steal";
        room.lastEvent = { type: "feud_steal", at: now() };
      } else {
        finishFeudRound(room, {
          playerId: room.feud.controllingPlayerId,
          stolen: false,
        });
      }
    }
  }

  function applyFeudGuess(room, player, text) {
    if (!["feud_play", "feud_steal"].includes(room.phase)) {
      const error = new Error("Guesses are closed right now");
      error.status = 400;
      throw error;
    }
    const guess = String(text || "").trim().slice(0, 80);
    if (!guess) {
      const error = new Error("Type a guess first");
      error.status = 400;
      throw error;
    }
    if (room.phase === "feud_play" && room.mode === "team" && player.teamId !== room.feud.controllingTeamId) {
      const error = new Error("Your team is waiting for this round");
      error.status = 400;
      throw error;
    }
    if (room.phase === "feud_steal" && room.mode === "team" && player.teamId !== room.feud.stealTeamId) {
      const error = new Error("Only the stealing team can guess now");
      error.status = 400;
      throw error;
    }

    const board = currentBoard(room);
    const matchIndex = findFeudMatch(guess, board.answers, room.feud.revealed);
    const record = {
      playerId: player.id,
      name: player.name,
      text: guess,
      matchIndex,
      at: now(),
    };
    room.feud.guesses.push(record);
    room.feud.lastGuess = record;

    if (room.phase === "feud_steal") {
      if (matchIndex >= 0) {
        revealFeudAnswer(room, matchIndex, player);
        finishFeudRound(room, { teamId: room.feud.stealTeamId, playerId: player.id, stolen: true });
      } else {
        finishFeudRound(room, {
          teamId: room.feud.controllingTeamId,
          playerId: room.feud.controllingPlayerId,
          stolen: false,
        });
      }
      touch(room);
      return;
    }

    if (matchIndex >= 0) {
      revealFeudAnswer(room, matchIndex, player);
      if (room.mode === "individual" && room.phase === "feud_play") {
        addScore(room, player, board.answers[matchIndex].points, 2);
        room.feud.bank = 0;
      }
    } else {
      registerStrike(room);
    }
    touch(room);
  }

  function hostFlipFeud(room, answerIndex) {
    if (!["feud_play", "feud_steal"].includes(room.phase)) {
      const error = new Error("Tiles can only flip during a Feud round");
      error.status = 400;
      throw error;
    }
    const flipped = revealFeudAnswer(room, Number(answerIndex), null);
    if (!flipped) return;
    if (room.phase === "feud_steal") {
      finishFeudRound(room, { teamId: room.feud.stealTeamId, stolen: true });
    }
    touch(room);
  }

  function buildCharadesQueue(room) {
    const queue = [];
    if (room.mode === "team") {
      const teams = activeTeams(room);
      const maxLen = Math.max(
        1,
        ...teams.map((team) => room.players.filter((player) => player.teamId === team.id).length)
      );
      const rounds = Math.max(2, maxLen);
      for (let round = 0; round < rounds; round += 1) {
        for (const team of teams) {
          const members = room.players.filter((player) => player.teamId === team.id);
          if (!members.length) continue;
          const actor = members[round % members.length];
          queue.push({ teamId: team.id, actorId: actor.id });
        }
      }
    } else {
      const actors = room.players.slice();
      for (const actor of actors) {
        queue.push({ teamId: null, actorId: actor.id });
      }
      if (actors.length) {
        for (const actor of actors) queue.push({ teamId: null, actorId: actor.id });
      }
    }
    return queue;
  }

  function startCharades(room) {
    const deck = charadesDeck(room).slice().sort(() => Math.random() - 0.5);
    room.charades = {
      deck,
      used: [],
      queue: buildCharadesQueue(room),
      turnIndex: 0,
      actorId: null,
      teamId: null,
      promptId: null,
      promptText: null,
      difficulty: null,
      actorRevealed: false,
      skipsLeft: 1,
      startedAt: null,
      endsAt: null,
      result: null,
      turnsPlayed: 0,
    };
    room.phase = "charades_ready";
    prepareCharadesTurn(room);
  }

  function nextPrompt(room) {
    const charades = room.charades;
    const unused = charades.deck.filter((item) => !charades.used.includes(item.id));
    const pick = unused[0] || charades.deck[charades.turnsPlayed % charades.deck.length];
    charades.used.push(pick.id);
    charades.promptId = pick.id;
    charades.promptText = pick.prompt;
    charades.difficulty = pick.difficulty;
  }

  function prepareCharadesTurn(room) {
    const charades = room.charades;
    if (!charades.queue.length) {
      finishTournament(room);
      return;
    }
    if (charades.turnIndex >= charades.queue.length) {
      finishTournament(room);
      return;
    }
    const turn = charades.queue[charades.turnIndex];
    charades.actorId = turn.actorId;
    charades.teamId = turn.teamId;
    charades.actorRevealed = false;
    charades.skipsLeft = 1;
    charades.startedAt = null;
    charades.endsAt = null;
    charades.result = null;
    nextPrompt(room);
    room.phase = "charades_ready";
    room.lastEvent = { type: "charades_ready", at: now() };
  }

  function beginCharadesActing(room) {
    if (room.phase !== "charades_ready") return;
    room.charades.startedAt = now();
    room.charades.endsAt = now() + room.charadesSeconds * 1000;
    room.phase = "charades_acting";
    room.lastEvent = { type: "charades_acting", at: now() };
    touch(room);
  }

  function resolveCharades(room, result) {
    if (!["charades_ready", "charades_acting"].includes(room.phase)) return;
    const charades = room.charades;
    charades.result = result;
    if (result === "got") {
      const actor = room.players.find((player) => player.id === charades.actorId);
      if (room.mode === "team" && charades.teamId) {
        addTeamScore(room, charades.teamId, 500, 3);
        if (actor) {
          actor.score += 500;
          actor.stageScores[3] = (actor.stageScores[3] || 0) + 500;
          actor.mvpScore = (actor.mvpScore || 0) + 500;
        }
      } else if (actor) {
        addScore(room, actor, 500, 3);
      }
    }
    charades.turnsPlayed += 1;
    room.phase = "charades_turn_end";
    room.lastEvent = { type: `charades_${result}`, at: now() };
    touch(room);
  }

  function skipCharades(room, actorOnly) {
    if (room.phase !== "charades_acting" && room.phase !== "charades_ready") {
      const error = new Error("Skip is only available during a turn");
      error.status = 400;
      throw error;
    }
    if (room.charades.skipsLeft <= 0) {
      const error = new Error("This turn already used its one skip");
      error.status = 400;
      throw error;
    }
    room.charades.skipsLeft = 0;
    nextPrompt(room);
    room.charades.actorRevealed = false;
    room.lastEvent = { type: "charades_skip", at: now() };
    if (actorOnly && room.phase === "charades_ready") {
      beginCharadesActing(room);
    } else {
      touch(room);
    }
  }

  function finishTournament(room) {
    ensureTeamScores(room);
    const teamStandings = activeTeams(room)
      .map((team) => ({
        id: team.id,
        name: team.name,
        color: team.color,
        score: room.teamScores[team.id]?.score || 0,
        stageScores: room.teamScores[team.id]?.stageScores || emptyStageScores(),
      }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    const playerStandings = room.players
      .slice()
      .map((player) => ({
        id: player.id,
        name: player.name,
        teamId: player.teamId,
        score: player.score,
        mvpScore: player.mvpScore || player.score,
        stageScores: player.stageScores,
      }))
      .sort((a, b) => b.mvpScore - a.mvpScore || b.score - a.score || a.name.localeCompare(b.name));
    room.finale = {
      teamStandings,
      playerStandings,
      winningTeam: room.mode === "team" ? teamStandings[0] || null : null,
      mvp: playerStandings[0] || null,
      champion:
        room.mode === "team"
          ? teamStandings[0] || null
          : playerStandings[0] || null,
    };
    room.phase = "finale";
    room.lastEvent = { type: "finale", at: now() };
  }

  function startGame(room) {
    if (!room.players.length) {
      const error = new Error("Wait for at least one player to join");
      error.status = 400;
      throw error;
    }
    if (room.mode === "team") {
      for (const player of room.players) {
        if (!player.teamId) player.teamId = smallestTeam(room);
      }
    }
    resetScores(room);
    const stage = room.stageSelect;
    if (stage === "2") startFeud(room);
    else if (stage === "3") startCharades(room);
    else startTrivia(room);
    touch(room);
  }

  function goNext(room) {
    if (room.phase === "lobby") {
      startGame(room);
      return;
    }
    if (room.phase === "trivia_question") {
      revealTrivia(room);
      return;
    }
    if (room.phase === "trivia_reveal") {
      room.phase = "trivia_leaderboard";
      touch(room);
      return;
    }
    if (room.phase === "trivia_leaderboard") {
      advanceTriviaQuestion(room);
      touch(room);
      return;
    }
    if (room.phase === "feud_round_end") {
      const nextIndex = room.feud.index + 1;
      if (nextIndex >= room.feud.boards.length) {
        if (room.stageSelect === "2") finishTournament(room);
        else startCharades(room);
      } else {
        room.feud.index = nextIndex;
        beginFeudRound(room);
      }
      touch(room);
      return;
    }
    if (room.phase === "charades_ready") {
      beginCharadesActing(room);
      return;
    }
    if (room.phase === "charades_turn_end") {
      room.charades.turnIndex += 1;
      prepareCharadesTurn(room);
      touch(room);
      return;
    }
    if (room.phase === "finale") {
      playAgain(room);
    }
  }

  function playAgain(room) {
    room.phase = "lobby";
    room.trivia = null;
    room.feud = null;
    room.charades = null;
    room.finale = null;
    room.paused = false;
    room.pauseStartedAt = null;
    room.usedTriviaIds = Array.isArray(room.usedTriviaIds) ? room.usedTriviaIds : [];
    resetScores(room);
    room.lastEvent = { type: "play_again", at: now() };
    touch(room);
  }

  function pauseGame(room) {
    if (room.paused || room.phase === "lobby" || room.phase === "finale") return;
    room.paused = true;
    room.pauseStartedAt = now();
    if (room.trivia) {
      room.trivia.questionRemainingMs = room.trivia.endsAt ? Math.max(0, room.trivia.endsAt - now()) : 0;
      room.trivia.advanceRemainingMs = room.trivia.advanceAt ? Math.max(0, room.trivia.advanceAt - now()) : 0;
    }
    if (room.charades?.endsAt) {
      room.charades.remainingMs = Math.max(0, room.charades.endsAt - now());
    }
    touch(room);
  }

  function resumeGame(room) {
    if (!room.paused) return;
    const pausedFor = Math.max(0, now() - (room.pauseStartedAt || now()));
    room.paused = false;
    room.pauseStartedAt = null;
    if (room.trivia) {
      if (room.phase === "trivia_question") {
        room.trivia.endsAt = now() + (room.trivia.questionRemainingMs || 0);
        room.trivia.startedAt = (room.trivia.startedAt || now()) + pausedFor;
        for (const answer of Object.values(room.trivia.answers || {})) {
          answer.at += pausedFor;
        }
      }
      if (room.trivia.advanceAt) {
        room.trivia.advanceAt = now() + (room.trivia.advanceRemainingMs || 0);
      }
    }
    if (room.charades?.endsAt && room.phase === "charades_acting") {
      room.charades.endsAt = now() + (room.charades.remainingMs || 0);
    }
    touch(room);
  }

  function addCustomTrivia(room, payload) {
    if (room.phase !== "lobby") {
      const error = new Error("Custom questions can be edited in the lobby");
      error.status = 400;
      throw error;
    }
    const prompt = String(payload.prompt || "").trim().slice(0, 180);
    const choices = Array.isArray(payload.choices)
      ? payload.choices.map((choice) => String(choice || "").trim().slice(0, 80))
      : [];
    const correctIndex = Number(payload.correctIndex);
    if (!prompt || choices.length !== 4 || choices.some((choice) => !choice)) {
      const error = new Error("Add a question and four answers");
      error.status = 400;
      throw error;
    }
    if (![0, 1, 2, 3].includes(correctIndex)) {
      const error = new Error("Mark the correct answer");
      error.status = 400;
      throw error;
    }
    if (room.customTrivia.length >= 20) {
      const error = new Error("Family trivia is limited to 20 custom questions");
      error.status = 400;
      throw error;
    }
    room.customTrivia.push({ id: id(), prompt, choices, correctIndex });
    touch(room);
  }

  function addCustomCharades(room, payload) {
    if (room.phase !== "lobby") {
      const error = new Error("Custom prompts can be edited in the lobby");
      error.status = 400;
      throw error;
    }
    const prompt = String(payload.prompt || "").trim().slice(0, 120);
    const difficulty = ["Easy", "Medium", "Hard"].includes(payload.difficulty)
      ? payload.difficulty
      : "Medium";
    if (!prompt) {
      const error = new Error("Add a charades prompt");
      error.status = 400;
      throw error;
    }
    if (room.customCharades.length >= 30) {
      const error = new Error("Family charades is limited to 30 custom prompts");
      error.status = 400;
      throw error;
    }
    room.customCharades.push({ id: id(), prompt, difficulty });
    touch(room);
  }

  function hostAction(code, hostToken, action, payload = {}) {
    const room = requireRoom(code);
    requireHost(room, hostToken);
    ensureTeamScores(room);
    switch (action) {
      case "setMode":
        if (room.phase !== "lobby") throw Object.assign(new Error("Mode is locked after start"), { status: 400 });
        room.mode = payload.mode === "individual" ? "individual" : "team";
        if (room.mode === "team") {
          for (const player of room.players) {
            if (!player.teamId) player.teamId = smallestTeam(room);
          }
        } else {
          for (const player of room.players) player.teamId = null;
        }
        touch(room);
        break;
      case "setTeamCount":
        if (room.phase !== "lobby") throw Object.assign(new Error("Teams are locked after start"), { status: 400 });
        room.mode = "team";
        room.teamCount = clamp(Number(payload.teamCount) || 2, 2, 4);
        autoBalance(room);
        touch(room);
        break;
      case "applyPreset": {
        if (room.phase !== "lobby") throw Object.assign(new Error("Presets are locked after start"), { status: 400 });
        const preset = String(payload.preset || "");
        if (preset === "individual") {
          room.mode = "individual";
          for (const player of room.players) player.teamId = null;
        } else if (preset === "3v3" || preset === "2v2v2" || preset === "4teams") {
          room.mode = "team";
          room.teamCount = preset === "2v2v2" ? 3 : preset === "4teams" ? 4 : 2;
          autoBalance(room);
        } else {
          throw Object.assign(new Error("Choose 3v3, 2v2v2, or Individual"), { status: 400 });
        }
        touch(room);
        break;
      }
      case "setStageSelect":
        if (room.phase !== "lobby") throw Object.assign(new Error("Stage is locked after start"), { status: 400 });
        room.stageSelect = ["full", "1", "2", "3"].includes(String(payload.stageSelect))
          ? String(payload.stageSelect)
          : "full";
        touch(room);
        break;
      case "setTimers":
        if (room.phase !== "lobby") throw Object.assign(new Error("Timers are locked after start"), { status: 400 });
        room.triviaSeconds = clamp(Number(payload.triviaSeconds) || 20, 5, 60);
        room.charadesSeconds = clamp(Number(payload.charadesSeconds) || 60, 10, 120);
        touch(room);
        break;
      case "setTriviaCount":
        if (room.phase !== "lobby") throw Object.assign(new Error("Trivia length is locked after start"), { status: 400 });
        room.triviaCount = allowedTriviaCount(payload.triviaCount);
        touch(room);
        break;
      case "setSnow":
        room.snow = Boolean(payload.snow);
        touch(room);
        break;
      case "addCustomTrivia":
        addCustomTrivia(room, payload);
        break;
      case "removeCustomTrivia":
        room.customTrivia = room.customTrivia.filter((item) => item.id !== payload.id);
        touch(room);
        break;
      case "addCustomCharades":
        addCustomCharades(room, payload);
        break;
      case "removeCustomCharades":
        room.customCharades = room.customCharades.filter((item) => item.id !== payload.id);
        touch(room);
        break;
      case "startGame":
        startGame(room);
        break;
      case "next":
        goNext(room);
        break;
      case "pause":
        pauseGame(room);
        break;
      case "resume":
        resumeGame(room);
        break;
      case "feudFlip":
        hostFlipFeud(room, payload.answerIndex);
        break;
      case "feudStrike":
        if (room.phase !== "feud_play") throw Object.assign(new Error("Strikes apply during the main Feud round"), { status: 400 });
        registerStrike(room);
        touch(room);
        break;
      case "feudJudge": {
        if (!["feud_play", "feud_steal"].includes(room.phase)) {
          throw Object.assign(new Error("No guess to judge"), { status: 400 });
        }
        const answerIndex = Number(payload.answerIndex);
        const last = room.feud.lastGuess;
        const player = last ? room.players.find((item) => item.id === last.playerId) : null;
        if (payload.accept) {
          if (room.phase === "feud_steal") {
            revealFeudAnswer(room, answerIndex, player);
            finishFeudRound(room, { teamId: room.feud.stealTeamId, playerId: player?.id, stolen: true });
          } else {
            revealFeudAnswer(room, answerIndex, player);
            if (room.mode === "individual" && player && room.phase === "feud_play") {
              const board = currentBoard(room);
              addScore(room, player, board.answers[answerIndex].points, 2);
            }
          }
        } else if (room.phase === "feud_steal") {
          finishFeudRound(room, {
            teamId: room.feud.controllingTeamId,
            playerId: room.feud.controllingPlayerId,
            stolen: false,
          });
        } else {
          registerStrike(room);
        }
        touch(room);
        break;
      }
      case "charadesStart":
        beginCharadesActing(room);
        break;
      case "charadesGotIt":
        resolveCharades(room, "got");
        break;
      case "charadesSkip":
        skipCharades(room, false);
        break;
      case "charadesTimesUp":
        resolveCharades(room, "time");
        break;
      case "charadesNextTurn":
        if (room.phase === "charades_turn_end") {
          room.charades.turnIndex += 1;
          prepareCharadesTurn(room);
          touch(room);
        }
        break;
      case "endCharades":
        if (String(room.phase).startsWith("charades")) finishTournament(room);
        touch(room);
        break;
      case "playAgain":
        playAgain(room);
        break;
      default:
        throw Object.assign(new Error("Unknown host action"), { status: 400 });
    }
    return room;
  }

  function playerAction(code, playerToken, action, payload = {}) {
    const room = requireRoom(code);
    const player = requirePlayer(room, playerToken);
    player.connected = true;
    player.lastSeen = now();
    ensureTeamScores(room);
    switch (action) {
      case "setTeam":
        setPlayerTeam(room, player, payload.teamId);
        break;
      case "answerTrivia": {
        if (room.paused || room.phase !== "trivia_question") {
          throw Object.assign(new Error(room.paused ? "Game Paused" : "Answers are locked"), { status: 400 });
        }
        if (room.trivia.answers[player.id]) break;
        const choiceIndex = Number(payload.choiceIndex);
        if (![0, 1, 2, 3].includes(choiceIndex)) {
          throw Object.assign(new Error("Pick one of the four answers"), { status: 400 });
        }
        room.trivia.answers[player.id] = { choiceIndex, at: now(), points: 0, correct: false };
        maybeAutoRevealTrivia(room);
        touch(room);
        break;
      }
      case "feudGuess":
        applyFeudGuess(room, player, payload.text);
        break;
      case "charadesReveal":
        if (room.charades?.actorId !== player.id) {
          throw Object.assign(new Error("Only the actor can reveal the prompt"), { status: 403 });
        }
        room.charades.actorRevealed = true;
        if (room.phase === "charades_ready") beginCharadesActing(room);
        else touch(room);
        break;
      case "charadesSkip":
        if (room.charades?.actorId !== player.id) {
          throw Object.assign(new Error("Only the actor can skip"), { status: 403 });
        }
        skipCharades(room, true);
        break;
      default:
        throw Object.assign(new Error("Unknown player action"), { status: 400 });
    }
    return { room, player };
  }

  function tick() {
    let changed = false;
    for (const room of rooms.values()) {
      if (!room.paused && room.phase === "trivia_question" && maybeAutoRevealTrivia(room)) changed = true;
      if (
        !room.paused &&
        (room.phase === "trivia_reveal" || room.phase === "trivia_leaderboard") &&
        room.trivia?.advanceAt &&
        now() >= room.trivia.advanceAt
      ) {
        advanceTriviaQuestion(room);
        touch(room);
        changed = true;
      }
      if (!room.paused && room.phase === "charades_acting" && room.charades?.endsAt && now() >= room.charades.endsAt) {
        resolveCharades(room, "time");
        changed = true;
      }
      const cutoff = now() - 15000;
      for (const player of room.players) {
        if (player.connected && player.lastSeen && player.lastSeen < cutoff) {
          player.connected = false;
          changed = true;
          room.version += 1;
        }
      }
    }
    return changed;
  }

  function publicPlayer(player) {
    return {
      id: player.id,
      name: player.name,
      teamId: player.teamId,
      connected: player.connected,
      score: player.score,
      mvpScore: player.mvpScore || 0,
      stageScores: player.stageScores,
    };
  }

  function leaderboard(room) {
    ensureTeamScores(room);
    if (room.mode === "team") {
      return activeTeams(room)
        .map((team) => ({
          id: team.id,
          name: team.name,
          color: team.color,
          score: room.teamScores[team.id]?.score || 0,
          stageScores: room.teamScores[team.id]?.stageScores || emptyStageScores(),
        }))
        .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    }
    return room.players
      .slice()
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .map((player) => ({
        id: player.id,
        name: player.name,
        score: player.score,
        stageScores: player.stageScores,
      }));
  }

  function viewState(room, viewer) {
    ensureTeamScores(room);
    const isHost = viewer?.role === "host";
    const player = viewer?.player || null;
    const question = currentQuestion(room);
    const board = currentBoard(room);
    const answeredCount = room.trivia ? Object.keys(room.trivia.answers).length : 0;
    const myAnswer = player && room.trivia ? room.trivia.answers[player.id] || null : null;

    let trivia = null;
    if (room.trivia && question) {
      const showAnswer = ["trivia_reveal", "trivia_leaderboard"].includes(room.phase);
      const distribution = [0, 0, 0, 0];
      if (showAnswer) {
        for (const answer of Object.values(room.trivia.answers)) {
          if (distribution[answer.choiceIndex] !== undefined) distribution[answer.choiceIndex] += 1;
        }
      }
      trivia = {
        index: room.trivia.index,
        total: room.trivia.questions.length,
        category: question.category,
        prompt: question.prompt,
        choices: question.choices,
        endsAt: room.paused
          ? now() + Math.max(0, room.trivia.questionRemainingMs || 0)
          : room.trivia.endsAt,
        advanceAt:
          room.phase === "trivia_reveal" || room.phase === "trivia_leaderboard"
            ? room.paused
              ? now() + Math.max(0, room.trivia.advanceRemainingMs || 0)
              : room.trivia.advanceAt
            : null,
        advanceSeconds: Math.round(TRIVIA_BUFFER_MS / 1000),
        startedAt: room.trivia.startedAt,
        seconds: room.triviaSeconds,
        answeredCount,
        playerCount: room.players.length,
        myChoice: myAnswer ? myAnswer.choiceIndex : null,
        myLocked: Boolean(myAnswer),
        correctIndex: showAnswer ? question.correctIndex : null,
        distribution: showAnswer ? distribution : null,
      };
    }

    let feud = null;
    if (room.feud && board) {
      const revealAll = room.phase === "feud_round_end";
      feud = {
        index: room.feud.index,
        total: room.feud.boards.length,
        prompt: board.prompt,
        strikes: room.feud.strikes,
        bank: room.feud.bank,
        controllingTeamId: room.feud.controllingTeamId,
        stealTeamId: room.feud.stealTeamId,
        controllingPlayerId: room.feud.controllingPlayerId,
        winnerTeamId: room.feud.winnerTeamId,
        winnerPlayerId: room.feud.winnerPlayerId,
        stolen: Boolean(room.feud.stolen),
        lastGuess: room.feud.lastGuess
          ? {
              name: room.feud.lastGuess.name,
              text: room.feud.lastGuess.text,
              matched: room.feud.lastGuess.matchIndex >= 0,
            }
          : null,
        answers: board.answers.map((answer, index) => {
          const open = revealAll || room.feud.revealed.includes(index);
          return {
            index,
            revealed: open,
            text: open ? answer.text : null,
            points: open ? answer.points : null,
          };
        }),
      };
    }

    let charades = null;
    if (room.charades) {
      const actor = room.players.find((item) => item.id === room.charades.actorId) || null;
      const isActor = Boolean(player && actor && player.id === actor.id);
      const turnOver = room.phase === "charades_turn_end" || room.phase === "finale";
      charades = {
        turnIndex: room.charades.turnIndex,
        turnCount: room.charades.queue.length,
        actorId: room.charades.actorId,
        actorName: actor ? actor.name : "Waiting",
        teamId: room.charades.teamId,
        teamName: teamById(room.charades.teamId)?.name || (actor ? actor.name : ""),
        difficulty: room.charades.difficulty,
        skipsLeft: room.charades.skipsLeft,
        endsAt:
          room.paused && room.phase === "charades_acting"
            ? now() + Math.max(0, room.charades.remainingMs || 0)
            : room.charades.endsAt,
        seconds: room.charadesSeconds,
        result: room.charades.result,
        isActor,
        prompt: null,
      };
      if (isActor && ["charades_ready", "charades_acting"].includes(room.phase) && room.charades.promptText) {
        charades.prompt = room.charades.promptText;
      }
      if (turnOver) {
        charades.revealedPrompt = room.charades.promptText;
      }
      if (isHost && !turnOver) {
        charades.hostHint = "The prompt stays on the actor's phone until the turn ends.";
      }
    }

    return {
      code: room.code,
      version: room.version,
      phase: room.phase,
      mode: room.mode,
      teamCount: room.teamCount,
      stageSelect: room.stageSelect,
      triviaSeconds: room.triviaSeconds,
      triviaCount: allowedTriviaCount(room.triviaCount),
      charadesSeconds: room.charadesSeconds,
      snow: room.snow,
      paused: Boolean(room.paused),
      teams: activeTeams(room),
      players: room.players.map(publicPlayer),
      customTrivia: isHost ? room.customTrivia : room.customTrivia.map((item) => ({ id: item.id })),
      customCharades: isHost ? room.customCharades : room.customCharades.map((item) => ({ id: item.id })),
      customTriviaCount: room.customTrivia.length,
      customCharadesCount: room.customCharades.length,
      leaderboard: leaderboard(room),
      trivia,
      feud,
      charades,
      finale: room.finale,
      lastEvent: room.lastEvent,
      you: player
        ? {
            id: player.id,
            name: player.name,
            teamId: player.teamId,
            score: player.score,
            stageScores: player.stageScores,
          }
        : null,
      serverNow: now(),
    };
  }

  function markHost(room, connected) {
    room.hostConnected = connected;
  }

  function markPlayerSeen(room, player) {
    player.connected = true;
    player.lastSeen = now();
  }

  return {
    rooms,
    load,
    persistList,
    createRoom,
    getRoom,
    requireRoom,
    joinRoom,
    hostAction,
    playerAction,
    viewState,
    tick,
    markHost,
    markPlayerSeen,
    findPlayerByToken,
    requireHost,
  };
}
