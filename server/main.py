import os
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_methods=["POST"],
    allow_headers=["*"],
)

OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY")
TRANSLATIONS_URL = "https://api.openai.com/v1/realtime/translations/client_secrets"


class SessionRequest(BaseModel):
    targetLanguage: str = "en"


@app.post("/session")
async def create_session(body: SessionRequest):
    if not OPENAI_API_KEY:
        raise HTTPException(status_code=500, detail="OPENAI_API_KEY not set")

    async with httpx.AsyncClient() as client:
        response = await client.post(
            TRANSLATIONS_URL,
            headers={
                "Authorization": f"Bearer {OPENAI_API_KEY}",
                "Content-Type": "application/json",
            },
            json={
                "session": {
                    "model": "gpt-realtime-translate",
                    "audio": {
                        "output": {"language": body.targetLanguage}
                    },
                }
            },
            timeout=10.0,
        )

    if not response.is_success:
        raise HTTPException(status_code=response.status_code, detail=response.text)

    return response.json()
