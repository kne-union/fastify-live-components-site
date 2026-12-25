module.exports = ({ DataTypes, definePrimaryType }) => {
  return {
    model: {
      siteId: Object.assign(definePrimaryType('siteId'), {
        allowNull: false,
        comment: '所属站点'
      }),
      nodeId: Object.assign(definePrimaryType('nodeId'), {
        allowNull: false,
        comment: '文件节点'
      }),
      action: {
        type: DataTypes.STRING,
        allowNull: false,
        defaultValue: 'edit',
        comment: '历史动作'
      },
      label: {
        type: DataTypes.STRING,
        allowNull: false,
        defaultValue: '',
        comment: '历史摘要'
      },
      path: {
        type: DataTypes.STRING,
        allowNull: false,
        defaultValue: '',
        comment: '变更路径'
      },
      content: {
        type: DataTypes.TEXT,
        allowNull: false,
        comment: '该条历史对应的文件内容'
      }
    },
    associate: ({ history, site, node }) => {
      history.belongsTo(site, { foreignKey: 'siteId' });
      history.belongsTo(node, { foreignKey: 'nodeId' });
    },
    options: {
      comment: 'Live 组件站点文件编辑历史',
      indexes: [{ fields: ['site_id', 'node_id'] }]
    }
  };
};
