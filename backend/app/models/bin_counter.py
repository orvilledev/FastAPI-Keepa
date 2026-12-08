"""Pydantic models for Bin Counter session APIs."""
from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel, Field


class BinCounterMetaUpdate(BaseModel):
    employee: Optional[str] = None
    department: Optional[str] = None
    memo: Optional[str] = None
    external_id: Optional[str] = None
    default_location: Optional[str] = None


class BinCounterNameUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class BinCounterScanRequest(BaseModel):
    bin_number: str
    code: str
    amount: int = Field(default=1, ge=1, le=9999)


class BinCounterLineCountUpdate(BaseModel):
    counted_qty: int = Field(ge=0, le=1_000_000)


class BinCounterBinRequest(BaseModel):
    bin_number: str


class BinCounterLineResponse(BaseModel):
    id: str
    line_number: int
    item: str
    upc: str = ""
    bin_number: str
    pick_zone: str = ""
    location: str = ""
    expected_qty: int = 0
    counted_qty: int = 0
    is_unexpected: bool = False


class BinCounterBinResponse(BaseModel):
    bin_number: str
    completed: bool = False
    completed_at: Optional[str] = None


class BinCounterSessionSummary(BaseModel):
    id: str
    source_filename: str
    line_count: int = 0
    bin_count: int = 0
    bins_completed: int = 0
    progress_status: str = "Not Started"
    employee: str = ""
    department: str = "Admin"
    memo: str = ""
    external_id: str = ""
    default_location: str = "FULFILLMENT CENTER"
    created_by_email: str = ""
    created_by_name: str = ""
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    archived_at: Optional[str] = None


class BinCounterSessionListResponse(BaseModel):
    sessions: List[BinCounterSessionSummary]
    total: int


class BinCounterSessionDetailResponse(BaseModel):
    session: BinCounterSessionSummary
    lines: List[BinCounterLineResponse]
    bins: List[BinCounterBinResponse]


class BinCounterScanResult(BaseModel):
    line: BinCounterLineResponse
    created: bool = False
    message: str = ""
