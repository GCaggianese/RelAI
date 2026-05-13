import os
import json
import httpx

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel


try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    # Fine if python-dotenv is not installed.
    pass


app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_methods=["POST", "OPTIONS"],
    allow_headers=["*"],
)

OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY")
OPENAI_SAFETY_IDENTIFIER = os.environ.get(
    "OPENAI_SAFETY_IDENTIFIER",
    "local-dev-user",
)

TRANSLATIONS_CLIENT_SECRETS_URL = (
    "https://api.openai.com/v1/realtime/translations/client_secrets"
)


class SessionRequest(BaseModel):
    targetLanguage: str = "en"


@app.post("/session")
async def create_session(body: SessionRequest):
    if not OPENAI_API_KEY:
        raise HTTPException(status_code=500, detail="OPENAI_API_KEY not set")

    target_language = body.targetLanguage.strip() or "en"

    payload = {
        "session": {
            "model": "gpt-realtime-translate",
            "audio": {
                "output": {
                    "language": target_language,
                },
            },
        },
    }

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(20.0, connect=10.0)
        ) as client:
            response = await client.post(
                TRANSLATIONS_CLIENT_SECRETS_URL,
                headers={
                    "Authorization": f"Bearer {OPENAI_API_KEY}",
                    "Content-Type": "application/json",
                    "OpenAI-Safety-Identifier": OPENAI_SAFETY_IDENTIFIER,
                },
                json=payload,
            )
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not reach OpenAI: {exc}",
        )

    if not response.is_success:
        raise HTTPException(
            status_code=response.status_code,
            detail=response.text,
        )

    data = response.json()

    # Do NOT print data["value"]; that is the ephemeral browser secret.
    print(
        json.dumps(
            {
                "created_translation_session": True,
                "target_language": target_language,
                "client_secret_expires_at": data.get("expires_at"),
                "session_id": data.get("session", {}).get("id"),
                "session_type": data.get("session", {}).get("type"),
                "model": data.get("session", {}).get("model"),
            },
            indent=2,
        )
    )

    return data
