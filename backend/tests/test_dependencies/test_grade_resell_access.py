"""Grade & Resell SKUs and its GRS Catalog are open to signed-in users except Hello."""

from app.dependencies import is_gr_catalog_allowed_user, is_grade_resell_allowed_user


def test_grade_resell_blocks_hello_only(monkeypatch):
    monkeypatch.setattr("app.dependencies.is_superadmin_user", lambda user, db: False)

    assert is_grade_resell_allowed_user({"email": "stephanie@metroshoewarehouse.com"}, object())
    assert is_grade_resell_allowed_user({"email": " Sunshine@MetroShoeWarehouse.com "}, object())
    assert is_grade_resell_allowed_user({"email": "paolo@metroshoewarehouse.com"}, object())
    assert is_grade_resell_allowed_user({"email": "warehouse1@metroshoewarehouse.com"}, object())
    assert not is_grade_resell_allowed_user({"email": "hello@warehouserepublic.com"}, object())
    assert not is_grade_resell_allowed_user({"email": " Hello@WarehouseRepublic.com "}, object())
    assert not is_grade_resell_allowed_user({"email": ""}, object())


def test_grade_resell_includes_superadmin(monkeypatch):
    monkeypatch.setattr("app.dependencies.is_superadmin_user", lambda user, db: True)

    assert is_grade_resell_allowed_user({"email": "someone-else@example.com"}, object())
    assert not is_grade_resell_allowed_user({"email": "hello@warehouserepublic.com"}, object())


def test_gr_catalog_follows_grade_resell_access(monkeypatch):
    monkeypatch.setattr("app.dependencies.is_superadmin_user", lambda user, db: False)

    assert is_gr_catalog_allowed_user({"email": "stephanie@metroshoewarehouse.com"}, object())
    assert is_gr_catalog_allowed_user({"email": "sunshine@metroshoewarehouse.com"}, object())
    assert is_gr_catalog_allowed_user({"email": "paolo@metroshoewarehouse.com"}, object())
    assert not is_gr_catalog_allowed_user({"email": "hello@warehouserepublic.com"}, object())

    monkeypatch.setattr("app.dependencies.is_superadmin_user", lambda user, db: True)
    assert is_gr_catalog_allowed_user({"email": "someone-else@example.com"}, object())
    assert not is_gr_catalog_allowed_user({"email": "hello@warehouserepublic.com"}, object())
