"""Pydantic models for the Grade & Resell SKUs label tool."""
from pydantic import BaseModel


class GradeResellLookupResponse(BaseModel):
    upc: str
    external_id: str
    vendor: str
    style: str
    color: str
    size: str
    price: float
