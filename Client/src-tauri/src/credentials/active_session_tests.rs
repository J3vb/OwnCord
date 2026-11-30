use crate::active_session::ActiveSession;

#[test]
fn save_and_delete_credential_refuse_cross_profile_hosts_while_session_active() {
    let session = ActiveSession::new();
    session.set("untrusted.example");

    let save_err = session
        .ensure_no_other_session("corp.example")
        .expect_err("save_credential must be rejected for another host during an active session");
    assert!(save_err.contains("corp.example"), "{save_err}");

    let delete_err = session
        .ensure_no_other_session("corp.example")
        .expect_err("delete_credential must be rejected for another host during an active session");
    assert!(delete_err.contains("corp.example"), "{delete_err}");

    assert!(session
        .ensure_no_other_session("Untrusted.Example:443")
        .is_ok());
}

#[test]
fn save_and_delete_credential_checks_precede_store_ops_in_source() {
    let src = include_str!("../credentials.rs");
    for fn_name in ["save_credential", "delete_credential"] {
        let marker = format!("pub async fn {fn_name}(");
        let section = src
            .split(&marker)
            .nth(1)
            .unwrap_or_else(|| panic!("missing {fn_name} in credentials.rs"));
        let body = section
            .split("\n#[tauri::command")
            .next()
            .unwrap_or(section);
        let guard_pos = body
            .find("session.ensure_no_other_session(&host)?;")
            .unwrap_or_else(|| panic!("{fn_name} missing ensure_no_other_session(&host)"));
        let store_pos = body
            .find("run_store_op(")
            .unwrap_or_else(|| panic!("{fn_name} missing run_store_op"));
        assert!(
            guard_pos < store_pos,
            "{fn_name} must enforce ActiveSession before touching the credential store"
        );
    }
}
