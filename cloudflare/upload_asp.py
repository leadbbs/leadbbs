"""Worker-only adaptations for the original LeadBBS multipart and download handlers."""


def upload_script(path: str, data: bytes) -> bytes:
    # The Worker also checks these limits independently before any native code
    # receives a file. A settings edit must never grant arbitrary upload types.
    edits = {
        'inc/upload_setup.asp': (
            (':.jpg:.gif:.jpeg:.jpe:.zip:.rar:.torrent:.mp3:.swf:.png:.ogg:',
             ':.jpg:.gif:.jpeg:.jpe:.png:.pdf:.txt:'),
            ('DEF_FileMaxBytes = 8024000', 'DEF_FileMaxBytes = 2097152'),
            ('DEF_UploadOneDayMaxNum = 99', 'DEF_UploadOneDayMaxNum = 10'),
            ('DEF_UploadOnceNum = 10', 'DEF_UploadOnceNum = 3'),
        ),
        'a/inc/editor_fun.asp': (
            ('<p>注：附件大小限制为 ', '<p>支持 PNG、JPEG、GIF、PDF、TXT。每次最多三个，共 2048K。<br>注：附件大小限制为 '),
            # The Durable Object serves one synchronous ASP request at a time.
            # A progress request against the same object cannot run midway.
            ('Upl_IOfun = window.setTimeout(Upl_IO,100);',
             'document.getElementById("upload_doc").textContent = "正在上传附件，请稍候…";'),
            # Keep attachments as original bytes. Decoding large images and
            # generating thumbnails in the same Wasm heap can exhaust an isolate.
            ('\t\t\t\t\t\tProcessFile()', '\t\t\t\t\t\tUploadPhotoUrl_Small = ""'),
        ),
        'a/inc/get_remote_pic_fun.asp': (('Const Remote_Enable = 401', 'Const Remote_Enable = 0'),),
        'a/file.asp': (
            # Leave board permissions and the download key with LeadBBS. Never
            # redirect readers to a raw URL that skips the checks on later visits.
            ('Const LMT_RedirectFile = 1', 'Const LMT_RedirectFile = 0'),
            ('If LMT_RedirectFile = 1 or CheckFlag = 0 Then', 'If LMT_RedirectFile = 1 Then'),
            ('If isDown = 1 Then\n\t\t\tResponse.AddHeader "Content-Disposition","attachment;filename=" & FileName\n\t\tEnd If',
             'Response.AddHeader "Content-Disposition","attachment; filename*=UTF-8\'\'" & Replace(Server.UrlEncode(FileName),"+","%20")'),
            ('\n\t\tResponse.AddHeader "Content-Disposition","filename=" & FileName\n',
             '\n\t\tResponse.AddHeader "Content-Disposition","inline"\n'),
        ),
    }
    for old, new in edits.get(path, ()):
        if data.count(old.encode()) != 1:
            raise ValueError(f"Unexpected upload code in {path}: {old!r}")
        data = data.replace(old.encode(), new.encode())
    return data
