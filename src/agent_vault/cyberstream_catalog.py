"""Curated CyberStream operations. Routes and verbs are fixed by the catalog."""
from dataclasses import dataclass
from pathlib import PureWindowsPath
from string import Formatter
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, create_model

SERVICE = "cyberstream"
MAX_SUBTITLE = 20 * 1024 * 1024
Text = Annotated[str, Field(min_length=1, max_length=500)]
Identifier = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,160}$")]
Uuid = Annotated[str, Field(pattern=r"(?i)^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$")]
Positive = Annotated[int, Field(ge=1)]
Limit = Annotated[int, Field(ge=1, le=30)]
PAGE = {"page": (Positive, 1), "page_size": (Limit, 10)}
LIMIT = {"limit": (Limit, 10)}
MOVIE = "/movies/{movie_id}"
LIB = "/libraries/{library_id}"
RESOURCE = "/resources/{resource_id}"
SUB = RESOURCE + "/subtitles"
PATH_TYPES = dict(movie_id=Uuid, resource_id=Uuid, library_id=Positive, source_id=Positive,
                  job_id=Identifier, subtitle_id=Identifier)


def validate_scan_directory(value: str) -> str:
    path = PureWindowsPath(value.strip())
    if not path.parts or path.anchor or ".." in path.parts or "\x00" in value:
        raise ValueError("root_path 必须是存储源内的相对子目录")
    return value


ScanDirectory = Annotated[str, AfterValidator(validate_scan_directory),
                          Field(description="源根目录下的相对目录，例如「来自：云添加/湮灭」。省略时扫描整个存储源。")]
CATEGORIES = {
    "catalog": "找片与看片单", "libraries": "资源库", "playback": "剧集与播放",
    "personal": "收藏与续看", "subtitles": "字幕", "external": "站外资源搜索",
    "tasks": "扫描与任务", "metadata": "资料整理",
}


@dataclass(frozen=True)
class Operation:
    name: str
    category: str
    description: str
    method: str
    route: str
    path_fields: tuple[str, ...]
    model: type[BaseModel]

    def info(self, schema=False):
        item = {"service": SERVICE, "category": self.category, "operation": self.name,
                "description": self.description}
        if schema:
            item["inputSchema"] = self.model.model_json_schema()
        return item


def operation(category, name, description, route, fields=None, method="GET"):
    paths = tuple(key for _, key, _, _ in Formatter().parse(route) if key)
    args = {key: (PATH_TYPES[key], ...) for key in paths}
    args.update(fields or {})
    model = create_model(name.replace(".", "_"), __config__=ConfigDict(extra="forbid", strict=True), **args)
    return Operation(f"{SERVICE}.{name}", category, description, method, route, paths, model)


CANDIDATE = {"candidate_id": (Text, ...), "download_index": (Annotated[int, Field(ge=0)], 0)}
LINK = {"source": (Text, ...), "link": (Annotated[str, Field(max_length=2048)], ...)}
UPLOAD = {
    "filename": (Annotated[str, Field(pattern=r"(?i)^[^/\\:\x00-\x1f]{1,200}\.(srt|ass|ssa|vtt|sub|sup)$")], ...),
    "content_base64": (Annotated[str, Field(min_length=4, max_length=4*((MAX_SUBTITLE+2)//3),
                                           description="由客户端读取本地字幕原始字节后进行 Base64 编码")], ...),
    "set_default": (bool, False),
}
OPS = {op.name: op for op in [
    operation("catalog", "movies.search", "按片名搜索片库或查看最近入库的电影、影视", "/movies",
              {**PAGE, "keyword": (Annotated[str, Field(max_length=120)], "")}),
    operation("catalog", "movies.detail", "影片详情、剧情简介、年份和评分", MOVIE),
    operation("catalog", "movies.similar", "查找与指定影片类似的推荐", MOVIE+"/recommendations", LIMIT),
    operation("catalog", "movies.recommend", "推荐片单", "/recommendations", LIMIT),
    operation("catalog", "movies.filters", "查看片库可用的筛选条件", "/filters"),
    operation("libraries", "libraries.list", "列出资源库及编号", "/libraries"),
    operation("libraries", "libraries.movies", "按库浏览影片，支持类型、年份和国家筛选", LIB+"/movies",
              {**PAGE, "genre": (Text,None), "year": (int,None), "country": (Text,None)}),
    operation("libraries", "libraries.featured", "查看库内精选影片", LIB+"/featured", LIMIT),
    operation("libraries", "libraries.filters", "查看指定资源库的筛选条件", LIB+"/filters"),
    operation("playback", "movies.seasons", "查看剧集季与集数", MOVIE+"/seasons"),
    operation("playback", "movies.resources", "列出影片的资源版本和资源 ID，供播放或绑定字幕", MOVIE+"/resources"),
    operation("playback", "playback.qualities", "列出播放清晰度", RESOURCE+"/streaming-qualities"),
    operation("playback", "playback.external", "取得外部播放器播放信息", RESOURCE+"/external-playback"),
    operation("personal", "history.list", "查询观看历史和续看进度", "/user/history", PAGE),
    operation("personal", "favorites.list", "查看已收藏的影片", "/user/favorites", PAGE),
    operation("personal", "favorites.add", "将影片加入收藏", "/user/favorites/{movie_id}", method="POST"),
    operation("personal", "favorites.remove", "取消影片收藏", "/user/favorites/{movie_id}", method="DELETE"),
    operation("subtitles", "subtitles.list", "查看资源已有字幕和默认字幕", RESOURCE+"/subtitle-settings"),
    operation("subtitles", "subtitles.search", "搜索在线字幕、中英字幕及中文字幕候选", SUB+"/online/search",
              {**LIMIT, "keyword": (Text,None)}),
    operation("subtitles", "subtitles.download", "下载在线字幕候选，返回 Base64 文件内容", SUB+"/online/download", CANDIDATE, "POST"),
    operation("subtitles", "subtitles.bind", "将选中的在线字幕绑定到播放资源", SUB+"/online/bind",
              {**CANDIDATE, "confirm": (bool, False)}, "POST"),
    operation("subtitles", "subtitles.default", "设置资源默认字幕", SUB+"/{subtitle_id}/default", method="POST"),
    operation("subtitles", "subtitles.upload", "上传本地字幕文件并绑定到资源，可设为默认；客户端读取文件，保留原编码", SUB+"/upload", UPLOAD, "POST"),
    operation("external", "external.sources", "列出站外影视资源搜索来源", "/aggregator/sources"),
    operation("external", "external.search", "在指定站外资源站搜索影片", "/aggregator/search",
              {"source": (Text,None), "keyword": (Text,...), "page": (Positive,1)}),
    operation("external", "external.detail", "查看站外搜索结果详情和版本", "/aggregator/detail", LINK),
    operation("external", "external.magnet", "获取站外结果磁力链接", "/aggregator/magnet", LINK),
    operation("tasks", "scan.library", "启动指定资源库的扫描", LIB+"/scan", method="POST"),
    operation("tasks", "scan.source", "扫描指定目录，或扫描整个存储源", "/storage/sources/{source_id}/scan",
              {"root_path": (ScanDirectory, None)}, method="POST"),
    operation("tasks", "scan.status", "查看扫描是否完成和扫描进度", "/scan"),
    operation("tasks", "jobs.list", "查看后台任务列表", "/jobs"),
    operation("tasks", "jobs.detail", "查询任务状态和进度", "/jobs/{job_id}"),
    operation("tasks", "storage.sources", "列出存储源名称和编号", "/storage/sources"),
    operation("tasks", "storage.health", "查看存储源连接健康状态", "/storage/sources/{source_id}/health"),
    operation("metadata", "metadata.search", "搜索影片元数据匹配候选", MOVIE+"/metadata/search",
              {**LIMIT, "query": (Text,None), "year": (int,None)}),
    operation("metadata", "metadata.preview", "预览重新匹配影片资料后的差异", MOVIE+"/metadata/preview", method="POST"),
    operation("metadata", "metadata.match", "预览指定候选，apply 为 true 时应用匹配", MOVIE+"/metadata/match",
              {"candidate_id": (Text,...), "provider": (Text,None), "apply": (bool,False)}, "POST"),
    operation("metadata", "metadata.edit", "修改指定影片的片名、年份或剧情简介", MOVIE,
              {"title": (Text,None), "year": (int,None), "description": (Annotated[str,Field(max_length=8000)],None)}, "PATCH"),
]}


GENERIC_QUERIES = {"", "有什么", "有哪些服务", "有哪些工具", "有什么工具", "有哪些功能", "有哪些分类"}


def relevance(words, label):
    """Rank shared adjacent characters, since Chinese queries have no word boundaries,
    alongside literal matches of the query and its space-separated terms."""
    terms = words.split()
    pairs = {words[i:i+2] for i in range(len(words)-1)} - {term[-1] + " " for term in terms}
    return (10 * int(words in label) + sum(pair in label for pair in pairs)
            + (4 * sum(term in label for term in terms) if len(terms) > 1 else 0))


def ranked(words):
    matches = [(relevance(words, op.name.removeprefix(SERVICE+".") + " " + op.description), op)
               for op in OPS.values()]
    return sorted((match for match in matches if match[0]), key=lambda match: -match[0])


def discover(query):
    words = query.strip().lower()
    if words in OPS:
        return [OPS[words].info(True)]
    words = words.removeprefix(SERVICE).strip(" .:/")
    if words in GENERIC_QUERIES:
        return [{"service": SERVICE, "category": key, "name": name,
                 "count": sum(op.category == key for op in OPS.values())} for key, name in CATEGORIES.items()]
    for category, name in CATEGORIES.items():
        if words in (category, name):
            return [op.info() for op in OPS.values() if op.category == category]
    matches = ranked(words)
    return [op.info(len(matches) == 1) for _, op in matches[:5]]
