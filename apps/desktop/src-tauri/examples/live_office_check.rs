//! Opt-in, bounded live model check. Its secret arrives only through stdin.
use dlow_pet_agent_lib::{assets::FileVault, store::Store};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, BufReader, Write},
    path::PathBuf,
    process::{Command, Stdio},
};
use uuid::Uuid;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = String::new();
    io::stdin().read_line(&mut input)?;
    let configuration: Value = serde_json::from_str(&input)?;
    let key = configuration["apiKey"].as_str().ok_or("Missing API key")?;
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let directory = root
        .join(".local")
        .join(format!("office-live-{}", Uuid::new_v4()));
    std::fs::create_dir_all(directory.join("sessions"))?;
    let store = Store::open(&directory.join("host.sqlite"))?;
    let vault = FileVault {
        root: directory.join("files"),
    };
    let session = Uuid::new_v4().to_string();
    let run = Uuid::new_v4().to_string();
    let resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    let mut child = Command::new(resources.join("node"))
        .arg(resources.join("runtime.mjs"))
        .arg(directory.join("sessions"))
        .env_clear()
        .env("DLOW_PET_RESOURCE_DIR", &resources)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut writer = child.stdin.take().ok_or("Missing runtime input")?;
    let mut reader = BufReader::new(child.stdout.take().ok_or("Missing runtime output")?);
    writeln!(
        writer,
        "{}",
        json!({"id":"live-office","method":"submit","params":{"sessionId":session,"requestId":run,"apiKey":key,"baseUrl":configuration["baseUrl"],"model":configuration["model"],"capabilities":{"office":true,"browser":false},"message":"请使用真实的办公工具创建一个可编辑的 Word 文档，标题为 Dlow Pet 验证，正文只有这一段：内置文档引擎无需 Python 或 Office。文件名为 office-verification.docx。必须实际调用工具保存，完成后简短告诉我文件名。"}})
    )?;
    writer.flush()?;
    let mut tools = Vec::new();
    let mut completed = false;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            break;
        }
        let message: Value = serde_json::from_str(&line)?;
        if message["kind"] == "tool" {
            let name = message["name"].as_str().unwrap_or("");
            tools.push(name.to_string());
            let args = &message["args"];
            let result = match name {
                "check_capability" => Ok(json!({"allowed":true})),
                "read_asset" => {
                    vault.read_json(&store, args["assetId"].as_str().unwrap_or(""), &session)
                }
                "create_artifact" => {
                    use base64::Engine;
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(args["dataBase64"].as_str().unwrap_or(""))?;
                    vault
                        .create(
                            &store,
                            &session,
                            args["name"].as_str().unwrap_or(""),
                            "artifact",
                            &bytes,
                            message["operationId"].as_str(),
                            None,
                        )
                        .map(|asset| json!(asset))
                }
                _ => Err("This live fixture authorizes Office output only".into()),
            };
            let result = match result {
                Ok(result) => {
                    json!({"kind":"tool-result","id":message["id"],"ok":true,"result":result})
                }
                Err(error) => {
                    json!({"kind":"tool-result","id":message["id"],"ok":false,"error":error})
                }
            };
            writeln!(writer, "{result}")?;
            writer.flush()?;
        }
        if message["kind"] == "event" {
            match message["event"]["type"].as_str() {
                Some("run.completed") => {
                    completed = true;
                    break;
                }
                Some("run.failed" | "run.cancelled") => {
                    eprintln!(
                        "{}",
                        message["event"]["payload"]["error"]
                            .as_str()
                            .unwrap_or("Live task failed")
                            .replace(key, "[redacted]")
                    );
                    break;
                }
                _ => {}
            }
        }
    }
    writeln!(
        writer,
        "{}",
        json!({"id":"shutdown","method":"shutdown","params":{}})
    )?;
    writer.flush()?;
    let exited = child.wait()?.success();
    let outputs = vault.list(&store)?;
    let artifact = outputs
        .iter()
        .find(|asset| asset.extension == "docx")
        .ok_or("No real Word output was created")?;
    let path = vault.path(&store, &artifact.id)?;
    let transcript =
        std::fs::read_to_string(directory.join("sessions").join(format!("{session}.json")))?;
    if !completed || !exited || transcript.contains(key) {
        return Err("Live Office verification failed".into());
    }
    let result = json!({"passed":true,"runtimeExited":exited,"tools":tools,"outputPath":path,"outputBytes":artifact.size,"credentialInTranscript":false});
    std::fs::write(
        root.join(".local/live-office-result.json"),
        serde_json::to_vec_pretty(&result)?,
    )?;
    println!("{result}");
    Ok(())
}
