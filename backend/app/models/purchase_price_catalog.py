"""Pydantic models for the Purchase Price Catalog."""
from datetime import datetime
from decimal import Decimal
from typing import List, Union
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class PurchasePriceCatalogImportResult(BaseModel):
    imported: int
    invalid: int
    total_in_file: int
    replaced: bool = True


class PurchasePriceCatalogPriceUpdate(BaseModel):
    purchase_price: float = Field(..., ge=0, description="Updated purchase price")


class PurchasePriceCatalogRecordResponse(BaseModel):
    id: UUID
    item: str
    purchase_price: Union[Decimal, float, int, str]
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class PurchasePriceCatalogListResponse(BaseModel):
    items: List[PurchasePriceCatalogRecordResponse]
    total: int
    limit: int
    offset: int
    columns: List[str] = Field(default_factory=lambda: ["Item", "Purchase Price"])
