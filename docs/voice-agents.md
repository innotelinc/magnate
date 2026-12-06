# 🤖 Voice agents — plan terms

Voice agents are sold **with a plan**, never on the side: a plan carries one
agent, and every agent after that is the add-on, bought per agent. More agents
mean more calls answered at once.

## What a plan carries

| Plan | Agents included | Extra agent | Time conditions |
| --- | --- | --- | --- |
| Zeus **Phone** ($19.99/mo) | 1 | free | Yes |
| **AI Agents** add-on ($49/mo) | 1 | free | Yes |
| Any other plan | 0 | — | — |

The extra agents are **free for now**: `plans.agent_addon_cents` stays at 0, so
the storefront and the subscribe pages list the included agent and quote no
per-agent price. Nothing meters how much an agent is used — usage metering is a
later step, and it is not wired to `distro`.

The two numbers live on the plan row in Magnate (`plans.agents_included`,
`plans.agent_addon_cents`, `plans.time_conditions`), so the master dashboard
is the only place they are set — a subscribe page never hard-codes a price.

## Home and business

- **Home** is one agent: the agent the plan includes answers the line.
- **Business** is more agents: the first is the included one, and each
  additional agent runs on the same account, so the extra agents answer more
  calls at the same time. They are free for now (no usage metering).

## Add-on rules

- A plan that **already includes an agent** offers the add-on for the *next*
  agent: "additional agents after the one assigned", priced per agent.
- A plan that **includes no agent** (Monarch, Jellyfin, and every other service)
  is offered the **AI Agents** add-on instead — one agent for $49/month, then
  the same per-agent terms for more.
- The add-on is bought from its own funnel (`/signup?plan=agents`) and stays
  off the storefront grid (`highlighted = 2`), because it spends against the
  plan it belongs to.

## Time conditions

A plan with `time_conditions = 1` lets its agents run under **time
conditions**: the hours an agent answers, and the hours it hands off. The same
switch covers **voice** (an agent answering calls) and **automation** (the
workflows an agent runs), so a schedule is set once and both follow it.

`GET /api/plans?service=<slug>` exposes the terms as `agentsIncluded`,
`agentAddonCents` and `timeConditions`, plus the add-on itself as
`agentAddon` — that is what `subscribe.innotel.us` and every service page
quote.
