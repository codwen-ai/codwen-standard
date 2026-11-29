# Security policy

## Reporting a vulnerability

Report privately through GitHub's [private vulnerability reporting](https://docs.github.com/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository (**Security → Report a vulnerability**). Please do not open a public issue for
anything exploitable.

What to include:

- what an attacker can do, and the smallest reproduction you have;
- the version (`npm view @codwen/standard version`) and the Node version;
- whether the finding needs a repository the tool reads, or the tool's own output.

Expect an acknowledgement within a few days. There is no bounty program.

## What this package does with your machine

It reads files in the repository it is run against, writes only what a command explicitly asks for
(`codwen scaffold`, `codwen perf --update`, `codwen issues` with GitHub credentials), and has **no
runtime dependencies**. `codwen publish` shells out to `git`, `npm` and `gh` — that is the one place a
command name reaches a shell, and the values it passes are package specs and paths it built itself.

A check can be run against any repository, so treat the catalog as code: a `custom-script` check runs
the command it names, and a `http-probe` check makes a request. Review a facet before enabling it.
