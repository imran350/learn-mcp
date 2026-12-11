# Step 00: Readiness Check Notes

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | 26.15.0 |
| npm | 11.6.2 |
| git | 2.51.2.windows.1 |
| Cloudflare CLI (`cf`) | Not installed yet (Step 01 installs it) |

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Passed once I commit, tag and push this file | Nothing |
| 2. The terminal | Yes, on the first try | Nothing |
| 3. Reading TypeScript | Yes, on the first try | Nothing |
| 4. HTTP, JSON and APIs | Yes, on the first try | Nothing |
| 5. SQL basics | Yes, on the first try | Nothing |
| 6. Keeping secrets safe | Yes, on the first try | Nothing |
| 7. Working with Claude in a Claude project | Yes, in the Code tab of Claude Desktop, because a project could only upload copies of my folder | Nothing |

## Reflection

- What I learned: A tool should first validate its input, then call the service, and return a clear ok/message result. I also learned how HTTP status codes and JSON work, how SQL JOIN and GROUP BY combine rows, and that secrets must never be written in code or pushed to GitHub.
- What was hard: The TypeScript/zod code and the SQL JOIN with GROUP BY were the hardest parts for me. I worked through each check step by step and saved the four questions to review again point by point, so I understand them properly instead of only copying the answers.
- What I will learn next on my own: I will review input validation and fetch, HTTP and JSON, SQL primary and foreign keys, and secrets handling in simple words. In Step 01 I will install cf and confirm that npx cf prints a version.
