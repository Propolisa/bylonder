# The browser's JSON.


class JSONDecodeError(ValueError):
    pass


def dumps(value, indent=None, **kwargs):
    __pragma__('js', '{}', 'return JSON.stringify(value, null, indent ?? undefined);')


def loads(text, **kwargs):
    try:
        return _parsed(text)
    except ValueError as ex:
        raise JSONDecodeError(str(ex))


def _parsed(text):
    __pragma__('js', '{}', 'return JSON.parse(text, (key, value) => (value && typeof value == "object" && !Array.isArray(value) ? dict(value) : value));')


def dump(value, file, **kwargs):
    file.write(dumps(value, **kwargs))


def load(file, **kwargs):
    return loads(file.read())
