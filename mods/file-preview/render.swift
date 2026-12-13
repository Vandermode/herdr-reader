import AppKit
import PDFKit

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data(message.utf8))
    exit(1)
}
guard CommandLine.arguments.count == 3,
      let number = Int(CommandLine.arguments[2]),
      let document = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[1]))
else { fail("无法读取 PDF，请检查路径和权限。") }
if document.isLocked { fail("PDF 已加密，请在系统预览中解锁。") }
guard let page = document.page(at: number - 1) else { fail("页码超出范围。") }
var size = page.bounds(for: .cropBox).size
if page.rotation % 180 != 0 { size = NSSize(width: size.height, height: size.width) }
let scale = 2600 / max(size.width, size.height)
guard scale.isFinite, scale > 0, min(size.width, size.height) * scale >= 1 else { fail("无效的页面尺寸。") }
let image = page.thumbnail(of: NSSize(width: size.width * scale, height: size.height * scale), for: .cropBox)
guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
      let data = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:])
else { fail("无法渲染此页。") }
let output = FileHandle.standardOutput
output.write(Data("\(document.pageCount)\n".utf8))
output.write(data)
