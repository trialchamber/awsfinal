# AI Study Buddy: project brief for Claude

Read this whole file before doing anything. It explains what this project is, how every piece works, the decisions already made and why, how to test changes, and where things stand right now. If a request conflicts with something here, point out the conflict before acting.

---

## 1. Who you are helping, and how to work with them

- Two university students are doing a **final exam team project** for an AWS course. The in-class presentation is on **December 15, 2026**.
- They are **not experienced programmers**. Explain everything in plain language, define jargon the first time you use it, and give click-by-click AWS console steps (exact menu names, region, what they should see).
- **Keep it simple.** The goal is a small, working prototype they can explain, not a production system. Do not add frameworks, build tools, npm packages, extra AWS services or features unless they ask. Prefer the smallest change that works.
- They must be able to **explain the code in class**, so keep it readable and commented, and don't use clever tricks.
- When a decision is theirs (e.g. changing what the app does), give a recommendation and ask. For small technical choices, decide, then say what you decided.
- Be honest about what you have and haven't verified. You cannot see their AWS account. Never claim something works on AWS unless they've confirmed it.

## 2. The assignment (must stay satisfied)

> "Team up with a classmate and create an application built on a combination of the AWS/API/AI resources and lessons covered in the course. Demonstrate your understanding by building a functional prototype of a program for a specific purpose of your choice."

The approved proposal: **AI Study Buddy**, a web app where a student pastes class notes and gets **5 AI-written quiz questions** back, saved so they can study later. It has two API endpoints: **`POST /notes`** (generate and save a quiz) and **`GET /quizzes`** (list saved quizzes). **Amazon Bedrock** writes the questions.

| Requirement | How it's met |
| --- | --- |
| AWS | Lambda, DynamoDB, IAM, CloudFormation, CloudWatch Logs |
| API | Amazon API Gateway **HTTP API** with `POST /notes` and `GET /quizzes` |
| AI | Amazon Bedrock, model **Amazon Nova Micro** (`amazon.nova-micro-v1:0`), via the **Converse API** |

Do **not** rename or remove these two endpoints, or replace Bedrock with a non-AWS AI, without the students agreeing first: the professor approved this design.

## 3. Repository layout

```
template.yaml          CloudFormation template: builds the ENTIRE backend in one step (GENERATED, see section 7)
lambda_function.py     Backend code, fully commented. Source of truth for the Lambda code.
index.html             The whole front end: one self-contained file, no dependencies, opened by double-clicking.
tests/
  template_base.yaml   Template with a __LAMBDA_CODE__ placeholder. EDIT THIS, not template.yaml.
  build_template.py    Generates template.yaml from template_base.yaml + lambda_function.py
  fake_aws.py          Stand-ins for Bedrock and DynamoDB (mimic real behaviour, e.g. Decimal numbers)
  test_backend.py      19 backend checks
  local_api.py         Local stand-in for API Gateway (HTTP API, payload format 2.0) running the real handler
  e2e_test.py          Drives index.html in Chrome (Playwright) against local_api.py
  screenshot-*.png     What the app looks like
```

`build/` is a generated folder: don't commit it (add it to `.gitignore`).

## 4. Architecture and request flow

```
Browser (index.html) --HTTPS/JSON--> API Gateway (HTTP API) --event--> Lambda (Python 3.12)
                                                                         |--> Bedrock Converse (Nova Micro)
                                                                         |--> DynamoDB (PutItem / Scan)
                                                                         '--> CloudWatch Logs (print/errors)
IAM role on Lambda: bedrock:InvokeModel on the one model; dynamodb:PutItem + Scan on the one table; basic logging.
Everything is created by CloudFormation from template.yaml.
```

**POST /notes, step by step:**
1. Page sends `fetch(API_URL + "/notes", {method: "POST", body: JSON.stringify({notes, subject})})`. **No Content-Type header on purpose** (see decision D2).
2. API Gateway matches the route and sends a payload-format-2.0 event to Lambda.
3. `lambda_handler` routes on `event.requestContext.http.method` + `event.rawPath`.
4. `make_quiz`: decodes the body (handles `isBase64Encoded`), validates notes (20–15,000 chars), subject defaults to `"General"` (max 60 chars).
5. Calls `bedrock.converse(modelId=MODEL_ID, system=[SYSTEM prompt], messages=[notes], inferenceConfig={maxTokens:1000, temperature:0.3})`.
6. `read_questions` extracts the JSON between the first `[` and last `]`, keeps items with a non-empty `question`, and requires **at least 5** (keeps the first 5). Otherwise returns 502 and saves nothing.
7. `table.put_item` stores one item; returns **201** with the quiz.

**GET /quizzes:** `table.scan()` then sort newest first by `createdAt`, return **200** with a JSON list. No Bedrock call.

## 5. API contract (do not break without agreement)

`POST /notes` request body:
```json
{ "notes": "at least 20 characters of class notes", "subject": "Cloud Computing" }
```
`201` response (also the shape of each DynamoDB item and each element of `GET /quizzes`):
```json
{
  "quizId": "uuid4 string (partition key)",
  "createdAt": "2026-12-14T00:23:33.130344+00:00",
  "subject": "Cloud Computing",
  "notes": "original notes",
  "questions": [ { "question": "What does a GET request do?", "answer": "Retrieves data" } ],
  "modelId": "amazon.nova-micro-v1:0",
  "inputTokens": 180, "outputTokens": 140, "aiMs": 2100
}
```
Errors are always `{"error": "human-readable message"}`:

| Status | When |
| --- | --- |
| 400 | notes shorter than 20 or longer than 15,000 characters |
| 404 | unknown method/path inside Lambda (API Gateway itself also 404s unknown routes) |
| 500 | any unexpected exception: `"Server error: <ExceptionType>"` (e.g. bad JSON body, DynamoDB refused) |
| 502 | Bedrock call failed: `"AI request failed: <ExceptionType>"` (e.g. `ThrottlingException`, `AccessDeniedException`), or the AI didn't return 5 questions |

Every response includes `Access-Control-Allow-Origin: *`.

## 6. Decisions already made, and why (keep them unless there's a good reason)

- **D1 HTTP API, not REST API:** simpler and cheaper; we need nothing REST-only.
- **D2 No Content-Type header on the POST:** the browser sends `text/plain`, which is a CORS "simple request", so there is **no OPTIONS preflight**. CORS is *also* configured on the API (AllowOrigins `*`, methods GET/POST/OPTIONS, header content-type) as a safety net. If you add a JSON Content-Type header, the preflight comes back; that still works, but don't remove the API's CORS config.
- **D3 One Lambda for both routes** (Lambda proxy integration, payload format 2.0), routing on method + `rawPath`. The stage is `$default` with AutoDeploy, so paths have no `/prod` prefix.
- **D4 System prompt + user message:** rules live in the system prompt (exactly 5 questions, short answers, only facts from the notes, reply ONLY JSON `[{"question","answer"}]`); notes go in the user message. temperature 0.3, maxTokens 1000.
- **D5 Never trust AI output:** always parse and validate; never save a bad quiz.
- **D6 DynamoDB returns numbers as `Decimal`:** `json.dumps(..., default=to_json)` converts them. Never put Python `float` into DynamoDB (boto3 rejects it); use ints (e.g. `aiMs`).
- **D7 Table name from env var `TABLE_NAME`**, defaulting to `StudyBuddyQuizzes` (the name used by the manual-console build). CloudFormation names it `<StackName>-Quizzes` (normally `StudyBuddy-Quizzes`). The function is `StudyBuddy-Function`. The model comes from env var `MODEL_ID` (template parameter `ModelId`).
- **D8 Least-privilege IAM:** the role allows only `bedrock:InvokeModel` on `foundation-model/${ModelId}` (any region) plus `inference-profile/*` in the account/region, `dynamodb:PutItem`/`Scan` on the table ARN, and `AWSLambdaBasicExecutionRole` for logs. Converse needs `bedrock:InvokeModel`.
- **D9 Learner Lab support:** template parameter `ExistingRoleArn`. Empty means the template creates the role; if set (e.g. AWS Academy `LabRole` ARN), it uses that role instead (Condition `CreateRole`).
- **D10 Throttling:** stage default route settings are rate 5 requests/s, burst 20, to prevent bill-spam.
- **D11 Lambda:** python3.12, 256 MB, **30 s timeout** (HTTP API's integration timeout is also a fixed 30 s; the default 3 s would cut off the AI).
- **D12 Security of the page:** AI and user text is always inserted with `textContent`, never `innerHTML`, to prevent HTML injection. Keep it that way.
- **D13 No logins:** the API is public on purpose for a classroom demo. Next steps if asked: Cognito logins, a userId plus Query instead of Scan.

## 7. CRITICAL: the Lambda code exists in two places

CloudFormation only accepts about **4,000 characters** of inline Lambda code (`Code.ZipFile`). So:

- `lambda_function.py` is the readable, commented source of truth (handler `lambda_function.lambda_handler` if pasted into the console manually).
- `template.yaml` contains a **compact copy** (comments and docstrings stripped, 1-space indents, handler `index.lambda_handler`) generated by `tests/build_template.py`. It is currently about 3,470 characters; the script refuses to build over 3,900.

**Workflow for any backend change:**
1. Edit `lambda_function.py` (and/or `tests/template_base.yaml` for infrastructure changes; never hand-edit `template.yaml`).
2. `python3 tests/build_template.py .` regenerates `template.yaml` and `build/index.py`.
3. Run the tests (section 8) on **both** `lambda_function.py` and `build/index.py`.
4. Commit `lambda_function.py`, `tests/template_base.yaml` and the regenerated `template.yaml` together.

Watch out: the build replaces every run of 4 spaces with 1 space, so don't put 4 consecutive spaces inside a string literal.

## 8. Testing (run before every commit)

```bash
python3 tests/build_template.py .
python3 tests/test_backend.py lambda_function.py      # expect: ALL 19 CHECKS PASSED
python3 tests/test_backend.py build/index.py          # same code as inside template.yaml
# Full browser test (needs Python Playwright + Chrome; edit executable_path in e2e_test.py if Chrome isn't at /usr/bin/google-chrome):
python3 tests/local_api.py build/index.py 8765 &      # local stand-in for API Gateway
python3 tests/e2e_test.py index.html http://127.0.0.1:8765 /tmp/shots   # expect: E2E OK
```
- Restart `local_api.py` before each e2e run: it keeps quizzes in memory, and the test expects exactly one saved quiz.
- No real AWS account is needed for tests: `fake_aws.py` replaces boto3. Real-AWS checking is done by the students (section 10).
- Add a test for any new behaviour. Keep `fake_aws.py` realistic (Decimal numbers, float rejection, real Converse response shape).

## 9. Front end (`index.html`)

- One file with inline CSS and JS, no libraries; it works when opened straight from disk (`file://`).
- **Connecting to the API:** `let API_URL = "";` near the top of the script. If empty, the page uses `?api=<url>` from the address bar, then the URL saved in `localStorage` (`studyBuddyApi`); if none, it shows a **Connect** box. The URL check accepts `https://` (and `http://` only for local testing). To hard-wire a deployment, put the ApiUrl in `API_URL`.
- Sections: (1) Subject + Notes (with "Use sample notes" and a character counter), (2) Your quiz (question cards with Show/Hide answer, plus tags for model, AI time, tokens and quizId), (3) Saved quizzes (cards, click to reopen; "Refresh" calls GET), (4) "Behind the scenes: last API call" (method, URL, status, ms, request and response JSON: good for explaining the API in class).
- **"Quiz the class" present mode:** full-screen, Space = reveal answer, arrow keys = previous/next, Esc = exit. `openPresent()` and the Space handler call `document.activeElement.blur()`. This fixed a real bug where Space re-clicked the focused button and jumped back to question 1. Keep it.
- The status badge in the header says Connected to AWS / Can't reach API (it calls GET /quizzes on load).
- The students asked to **remove** the emoji service "pipeline" strip that used to be under the header. Don't bring it back.
- Style: indigo/violet header gradient, white cards, system fonts. Keep changes consistent with this.

## 10. Deployment (what the students do in the AWS console)

1. Region **us-east-1 (N. Virginia)** for everything.
2. CloudFormation → Create stack → With new resources → Upload `template.yaml` → stack name `StudyBuddy` → ModelId default; ExistingRoleArn empty (or LabRole ARN on Learner Lab) → tick "I acknowledge that AWS CloudFormation might create IAM resources" → Submit → wait for **CREATE_COMPLETE**.
3. Outputs tab: copy **ApiUrl**.
4. Open `index.html`, paste the ApiUrl into Connect (or into `API_URL`), then you should see a green badge.
5. Use sample notes → Generate 5 questions.

Real-AWS checks: (1) `<ApiUrl>/quizzes` in a browser tab returns JSON; (2) generating works; (3) DynamoDB → `StudyBuddy-Quizzes` → Explore table items shows the quiz and notes; (4) Refresh and reopen a saved quiz.
Debugging: Lambda → `StudyBuddy-Function` → Monitor → View CloudWatch logs (the code prints Bedrock and AI-format errors).
Clean-up after grading: delete the CloudFormation stack (removes everything).
Updating code after deploying: CloudFormation → select the stack → Update → Replace template → upload the new `template.yaml`. To change only the model: Update → use current template → change ModelId.

## 11. CURRENT STATUS and open problem (as of Dec 14, 2026)

- All code is written and passes local tests. It has **not yet been confirmed working on real AWS**.
- **Blocker:** one student's account gets **HTTP 429 "Too many tokens per day, please wait before trying again"** on the very first Bedrock request, even in the Bedrock playground. This is a known AWS issue with new accounts whose Bedrock tokens-per-day quota is **0** (Service Quotas → Amazon Bedrock → applied account-level value 0). It is not caused by our code, and waiting does not fix it. That account is on the **AWS Free plan** ($160 of "Explore AWS" credits).
- Things to try, in order:
  1. **Upgrade the account to the Paid plan** (Billing and Cost Management → Upgrade plan, or the Cost and Usage widget on Console Home → Upgrade Plan → Upgrade account). Credits remain usable. Do NOT upgrade by creating an AWS Organization or Control Tower (that wipes the credits). Wait 10–15 minutes, then retry the playground.
  2. Quotas are **per model, per region**: try other models (Nova Lite, Nova Pro, Llama, Mistral) and the other regions where Nova Micro runs in-region (Sydney ap-southeast-2, London eu-west-2). Free plan accounts don't support cross-region inference profiles.
  3. **Deploy in the groupmate's AWS account** (most reliable). Test the Bedrock playground there first.
  4. AWS Support case (Account and billing → General Info and Getting Started), asking for the default Bedrock quotas to be applied. It can take days.
- If a working model ID starts with `us.` / `eu.` / `global.` (an **inference profile**), IAM must change: the role needs `bedrock:InvokeModel` on the inference-profile ARN **and** on `arn:aws:bedrock:*::foundation-model/<base model id>` for the destination regions. Update `tests/template_base.yaml` (e.g. foundation-model resource `arn:aws:bedrock:*::foundation-model/*` scoped as tightly as practical), rebuild, retest, and explain the change.
- Fallback for the presentation if no account works: show everything else working (page, API Gateway, Lambda, DynamoDB) and the real 429 coming back from Bedrock (it proves the request reaches Bedrock), and tell the professor in advance. **Do not fake AI output** presented as real; if a demo mode is ever added, it must be clearly labelled on screen.

## 12. Things the students need to be able to explain (useful when they ask for help preparing)

- API basics: endpoint = method + path; GET reads, POST creates; status codes 200/201/400/404/500/502; JSON; stateless; CORS; throttling; HTTP API vs REST API; Lambda proxy integration; `$default` stage.
- AI: Bedrock = managed access to foundation models (no training/hosting); Nova Micro is the smallest, fastest, cheapest Amazon text model; Converse API is model-agnostic; system prompt vs user message; grounding ("only facts from the notes") reduces but doesn't remove hallucination; temperature; tokens (cost unit, about 3–4 characters); maxTokens caps length and cost; output validation; prompt injection is limited by the system prompt plus validation; Bedrock doesn't store prompts or completions or use them to train models (AWS Bedrock data protection docs). Each quiz costs well under 1 cent.
- AWS: Lambda (serverless, pay per use, cold starts, 30 s timeout); DynamoDB (NoSQL, partition key `quizId`, on-demand billing, PutItem vs Scan, Scan doesn't scale; use Query + userId in a real app); limits: 400 KB item max (why notes are capped at 15,000 chars) and 1 MB per Scan page; IAM least privilege; CloudFormation = infrastructure as code; CloudWatch Logs for debugging; boto3 is preinstalled in Lambda.
- Presentation plan (6–7 min): problem (1 min) → architecture (1.5 min) → live generate (1.5 min) → "Quiz the class" with 2 questions (1 min) → Behind-the-scenes panel + DynamoDB item (45 s) → saved quizzes + wrap-up/questions. Backup: pre-generated quizzes, screenshots, a 60 s screen recording, phone hotspot, log in to AWS before class.

## 13. GitHub conventions

- Small, focused commits with clear messages ("Allow Nova inference profiles in IAM policy"), not one giant commit.
- Work on a branch and open a pull request if both students are editing at once; otherwise commit to `main` carefully and pull before starting.
- **Never commit secrets**: no AWS access keys, `.env` files or account passwords. The ApiUrl is not a secret, but leave `API_URL` empty in the committed `index.html` unless both students agree.
- Suggested `.gitignore`: `build/`, `__pycache__/`, `.DS_Store`, `*.zip`, `.env`.
- Before committing a backend change, run section 8, and say in the commit/PR what you tested and what still needs checking on real AWS.

## 14. When you finish a task

Tell the students, in plain language: what changed, which file(s), what you tested, and the exact console steps they need to do next (if any). Keep it short.
