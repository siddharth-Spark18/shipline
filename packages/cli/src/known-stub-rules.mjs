// SHA-256 hashes of the .shipline/rules/*.md files Shipline 2.x shipped (LF-normalised text). Since 3.0 the per-stage rules
// folder is gone: `upgrade` uses these only to tell a rules file the team left alone (dropped) from one it edited (carried
// into .claude/skills/shipline-workflow/rules.md). Never change an entry: it records what a 2.x release wrote.
export const KNOWN_STUB_RULES = {
  'assess.md': ['7b3560011fcef21a1c36268cf49609c7ac1e4baab82d339b1ab1853f42586ec1'],
  'feasibility.md': ['b09cf5ff21c1e4ecb18d714bba201dbaefc044ec06840dcefc39cb920590a228'],
  'fix.md': ['f36f1df1b2cfb4472030f7ad075d1a511a732b153547ef994476aac1bda80420'],
  'implement.md': ['6b8956a0f74dcda08691377a36249d0af29191748ca3c3549f2fcdc14a188c10'],
  'outline.md': ['5837aefd4ecaf62891a42863e0c2fcf7f5b862e2988914c7adb92c3695502b2b'],
  'plan.md': ['01328226d3d510d9381af4c5e4fa31f43b7eb8e8bf93de081eae712565cd7d39'],
  'pr.md': ['8cf2f58b8e7ef3cd676b84a1c284829369e445e049e36c03115d7857b9a0f941'],
  'prepare.md': ['d035008a9ac0c1b7078b5e7d64402573bda35f6798dcc72c87939660eb9da67c'],
  'publish.md': ['4239fc5f1031b72b34c80e6ad83700c8199ad381baa0a864977aa0edd3fede66'],
  'question.md': ['76c56aed04b5a606084090b7be377e1c65ce145a271b9cd2e41cbfffce0c6d51'],
  'questions.md': ['74b19f1cd33cb87f471600fb63b50d83fe4914005e822da8acaa1881259cf8c5'],
  'refactor_plan.md': ['a929614b86aac2af59881aae25234e53f44d10cce00e0339a0b0f314f75ae9a6'],
  'reproduce.md': ['a68bd9093a93f840c275a2d4c2989e716eb39fcd01adf2dbe4f3d61c50894cde'],
  'research.md': ['818a84edf5bcc7b41994f1b0d3824fa4b32fe0505034f6a4a1cc57bc0989b159'],
  'review.md': ['83dfc02520901c914f8afe24523de30cc89f4dca5a3adb184584d612275246f1'],
  'root_cause.md': ['42312491d08529695ff32581a8789160a74b8ea53a55a8593a392159b42f02c2'],
  'ticket.md': ['72935e087979e1badfa712f2853507f5968e845b9347db3ec8c88a7477f9534a'],
  'upgrade.md': ['d6ed7c1698f90f1df52b15a79a06292c537f62adf296cfac0bcb328c1b945f88'],
  'verify.md': ['37d392f563cdb5c5598edd1cb94cf500b814635f793b14f3fc0703375ff18c6b'],
  'wireframes.md': ['fda457e6e00f143a02c627bdcfc3c0fe26055a543eec89df6d44d2248b752b77'],
  'write.md': ['f5caf86f0463c8bc4b9c4e28826ec656c1570de6feb511774d6b2f08ca693ece'],
};
