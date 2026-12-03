# Contributing to Ashwire

Have an idea from using Ashwire? [Open an issue](https://github.com/liladuz-maker/ashwire/issues) to describe it, or send a pull request with your change.

## Propose a change

1. Fork Ashwire on GitHub and clone your fork. Invited collaborators can clone the main repository directly.
2. From the latest main branch, create a branch for your change, for example `git switch -c improve-channel-picker`.
3. For changes to the live pilot, work in `cloudflare/`. Run `npm ci` and `npm run build` there and test the behavior you changed. Use your own test Discord server for live experiments.
4. Commit your work and push your branch, for example `git push -u origin improve-channel-picker`.
5. Open a pull request against `liladuz-maker/ashwire` on `main`. Describe what changed and how you tested it. Include a screenshot for dashboard changes if it helps the reviewer.

Keep bot tokens, personal messages and account secrets out of commits and screenshots. See the [license](LICENSE) and [upstream credits](NOTICE.md).
