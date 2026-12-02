// Fixed event vocabulary shared by the browser, log collector and funnel report.
export const PLAY_STEPS = ["visit", "picker_open", "picker", "town", "sortie", "battle", "command", "win", "loss", "draw", "drill", "drill_command", "drill_win", "after_loss", "castle", "gather", "next_day"] as const;
export type PlayStep = typeof PLAY_STEPS[number];
