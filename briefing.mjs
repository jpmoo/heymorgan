// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// The day's briefing and the news, as they are to be told (daemon.mjs, dayParts and newsTool, reads what they are made of).

export const NEWS_TOLD = " The user asked for the news, and it has just been read for you. Tell it as a good newsreader would: the main thing first, each story"
  + " in a sentence or two, naming an outlet where it matters, at most five stories unless they asked for more. Say first what is new in"
  + " a story they track, if anything is. Several items on one event are one story. Use only what is written there: add no cause, number, name or background of your own. Where outlets differ on a number,"
  + " say whose it is. Do not say you looked it up. Do not consult Claude.";

export const BRIEFING = " The user asked for their daily briefing, and everything for it has just been read for you. Give it now, whole, to be heard: about"
  + " two hundred words, in short paragraphs with no headings, lists or markdown, and no remarks on how it was made. In this order."
  + " The weather today where they are, in a sentence or two: how it is, the high and low, and rain or snow if any is likely."
  + " Then their calendar for today, in order, with times; leave out what is already over; if there is nothing, say so."
  + " Then their tasks: those overdue, those due today, then those available to work on. Name each where there are six or fewer in all;"
  + " of a longer list say how many, and name the most pressing."
  + " Then the news, in three to five sentences: the main event, anything new in a story they track, and one or two others. Several items on one event are one story."
  + " Use only what is written there, adding no cause, number, name or advice of your own. If a part could not be read, say that it could not,"
  + " never that there is nothing. Do not consult Claude, and offer nothing at the end.";

/** The day's tasks out of Talaris's two answers, sorted into overdue, due today and available, each once. */
export function dayTasks(today, available, day) {
  const rows = (answer) => String(answer).split("\n").filter((line) => /^- .*\[[^\]]+\]$/.test(line));
  // An answer that is neither tasks nor that there are none: it failed, and is passed on as it is.
  const failed = [today, available].filter((answer) => !rows(answer).length && !/No tasks match/.test(String(answer)));
  const lists = { "Overdue": [], "Due today": [], "Available to work on, not due today": [] }, seenIds = new Set();
  for (const line of [...rows(today), ...rows(available)]) {
    const id = line.slice(line.lastIndexOf("["));
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const due = /; due (\d{4}-\d\d-\d\d)|\(due (\d{4}-\d\d-\d\d)/.exec(line);
    const at = due?.[1] ?? due?.[2];
    lists[/ OVERDUE\b/.test(line) || (at && at < day) ? "Overdue" : at === day ? "Due today" : "Available to work on, not due today"].push(line.slice(0, -id.length).trim());
  }
  return [...Object.entries(lists).map(([name, some]) => `${name} (${some.length}):\n${some.slice(0, 15).join("\n") || "- none"}${some.length > 15 ? `\n- and ${some.length - 15} more` : ""}`),
    ...failed.map((answer) => `PART OF THIS COULD NOT BE READ: ${String(answer).slice(0, 300)}`)].join("\n\n");
}
