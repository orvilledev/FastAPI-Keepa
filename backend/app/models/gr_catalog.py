"""Pydantic models for the GRS Catalog."""
from datetime import datetime
from decimal import Decimal
from typing import List, Union
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class GrCatalogImportResult(BaseModel):
    imported: int
    invalid: int
    total_in_file: int
    added: int
    updated: int
    # Uploaded UPCs that are now on more than one External ID, so they cannot be scanned.
    shared_upcs: List[str] = Field(default_factory=list)
    # False until add_gr_catalog_label_details.sql has been run.
    label_details_saved: bool = True


class GrCatalogDeleteResult(BaseModel):
    deleted: int


class GrCatalogRecordResponse(BaseModel):
    id: UUID
    external_id: str
    upc_code: str
    vendor: str
    name: str
    price: Union[Decimal, float, int, str]
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class GrCatalogListResponse(BaseModel):
    items: List[GrCatalogRecordResponse]
    total: int
    limit: int
    offset: int
    columns: List[str] = Field(
        default_factory=lambda: ["External ID", "UPC Code", "Vendor", "Name", "Price"]
    )
