"""Pack List and Manifest Generator is open to signed-in users except Hello."""

from app.dependencies import is_pack_list_manifest_allowed_user


def test_pack_list_manifest_blocks_hello_only(monkeypatch):
    monkeypatch.setattr("app.dependencies.is_superadmin_user", lambda user, db: False)

    assert is_pack_list_manifest_allowed_user({"email": "stephanie@metroshoewarehouse.com"}, object())
    assert is_pack_list_manifest_allowed_user({"email": " Sunshine@MetroShoeWarehouse.com "}, object())
    assert is_pack_list_manifest_allowed_user({"email": "paolo@metroshoewarehouse.com"}, object())
    assert is_pack_list_manifest_allowed_user({"email": "johnbernard@metroshoewarehouse.com"}, object())
    assert is_pack_list_manifest_allowed_user({"email": "warehouse1@metroshoewarehouse.com"}, object())
    assert not is_pack_list_manifest_allowed_user({"email": "hello@warehouserepublic.com"}, object())
    assert not is_pack_list_manifest_allowed_user({"email": " Hello@WarehouseRepublic.com "}, object())
    assert not is_pack_list_manifest_allowed_user({"email": ""}, object())


def test_pack_list_manifest_includes_superadmin(monkeypatch):
    monkeypatch.setattr("app.dependencies.is_superadmin_user", lambda user, db: True)

    assert is_pack_list_manifest_allowed_user({"email": "someone-else@example.com"}, object())
    assert not is_pack_list_manifest_allowed_user({"email": "hello@warehouserepublic.com"}, object())
