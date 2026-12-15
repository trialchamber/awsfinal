# =====================================================================
#  AI Study Buddy - backend (AWS Lambda, Python 3.12)
#
#  API Gateway sends every request here. We look at the method + path:
#    POST /notes    -> ask Bedrock (AI) for 5 questions + answers,
#                      save notes + quiz in DynamoDB, return the quiz
#    GET  /quizzes  -> return every saved quiz, newest first
# =====================================================================

import base64
import json
import os
import time
import uuid
from datetime import datetime, timezone
from decimal import Decimal

import boto3  # AWS's Python library (already installed inside Lambda)

# ---- Connections to the other AWS services --------------------------
# Created once when Lambda starts, then reused by every request.
bedrock = boto3.client("bedrock-runtime")                  # the AI
table = boto3.resource("dynamodb").Table(
    os.environ.get("TABLE_NAME", "StudyBuddyQuizzes"))     # the database

# Which AI model to call. Set as an environment variable on the function.
MODEL_ID = os.environ.get("MODEL_ID", "amazon.nova-micro-v1:0")

# Instructions that tell the AI how to behave (the "system prompt").
SYSTEM = (
    "You are a study assistant. Write exactly 5 quiz questions that test "
    "the most important ideas in the student's notes, each with a short "
    "correct answer. Use only facts found in the notes. Reply with ONLY "
    'JSON in this form: [{"question": "...", "answer": "..."}]'
)


def to_json(value):
    """DynamoDB gives numbers back as Decimal; JSON needs int/float."""
    if isinstance(value, Decimal):
        return int(value) if value % 1 == 0 else float(value)
    raise TypeError(type(value).__name__)


def reply(status, data):
    """Package an HTTP response the way API Gateway expects it."""
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json",
                    "Access-Control-Allow-Origin": "*"},
        "body": json.dumps(data, default=to_json),
    }


def read_questions(ai_text):
    """Turn the AI's text answer into a clean list of 5 Q&A pairs.

    Models sometimes add a sentence or ```json fences around the JSON,
    so we cut out everything from the first [ to the last ].
    Returns None if the answer can't be used.
    """
    try:
        items = json.loads(ai_text[ai_text.index("["):ai_text.rindex("]") + 1])
    except ValueError:  # no brackets found, or not valid JSON
        return None
    quiz = []
    for item in items:
        if isinstance(item, dict) and str(item.get("question", "")).strip():
            quiz.append({"question": str(item["question"]).strip(),
                         "answer": str(item.get("answer", "")).strip()})
    return quiz[:5] if len(quiz) >= 5 else None


def make_quiz(event):
    """POST /notes : notes in -> AI -> save -> quiz out."""
    raw = event.get("body") or "{}"
    if event.get("isBase64Encoded"):  # API Gateway may encode the body
        raw = base64.b64decode(raw).decode("utf-8")
    body = json.loads(raw)
    notes = str(body.get("notes", "")).strip()
    subject = str(body.get("subject", "")).strip()[:60] or "General"
    if len(notes) < 20:
        return reply(400, {"error": "Please paste at least a few sentences of notes."})
    if len(notes) > 15000:
        return reply(400, {"error": "Notes are too long (max 15,000 characters)."})

    # 1) Ask the AI. Converse is Bedrock's standard "chat" API.
    started = time.time()
    try:
        result = bedrock.converse(
            modelId=MODEL_ID,
            system=[{"text": SYSTEM}],
            messages=[{"role": "user",
                       "content": [{"text": "Class notes:\n" + notes}]}],
            inferenceConfig={"maxTokens": 1000, "temperature": 0.3},
        )
    except Exception as err:
        print("Bedrock error:", repr(err))  # visible in CloudWatch Logs
        return reply(502, {"error": "AI request failed: " + type(err).__name__})

    ai_text = result["output"]["message"]["content"][0]["text"]
    questions = read_questions(ai_text)
    if not questions:
        print("Unusable AI answer:", ai_text)
        return reply(502, {"error": "The AI did not return 5 questions. Try again."})

    # 2) Save notes + quiz as one item in DynamoDB.
    usage = result.get("usage", {})
    quiz = {
        "quizId": str(uuid.uuid4()),                         # unique key
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "subject": subject,
        "notes": notes,
        "questions": questions,
        "modelId": MODEL_ID,
        "inputTokens": usage.get("inputTokens", 0),
        "outputTokens": usage.get("outputTokens", 0),
        "aiMs": int((time.time() - started) * 1000),
    }
    table.put_item(Item=quiz)

    # 3) Send it back to the web page.
    return reply(201, quiz)


def list_quizzes():
    """GET /quizzes : read every saved quiz, newest first."""
    items = table.scan().get("Items", [])
    items.sort(key=lambda q: q.get("createdAt", ""), reverse=True)
    return reply(200, items)


def lambda_handler(event, context):
    """Entry point: AWS calls this once per API request."""
    method = event.get("requestContext", {}).get("http", {}).get("method", "")
    path = event.get("rawPath", "")
    try:
        if method == "POST" and path == "/notes":
            return make_quiz(event)
        if method == "GET" and path == "/quizzes":
            return list_quizzes()
        return reply(404, {"error": "No endpoint for " + method + " " + path})
    except Exception as err:
        print("Server error:", repr(err))
        return reply(500, {"error": "Server error: " + type(err).__name__})
